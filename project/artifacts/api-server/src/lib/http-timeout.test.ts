import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_EXTERNAL_API_TIMEOUT_MS, UpstreamTimeoutError, externalApiTimeoutMs, fetchWithTimeout } from "./http-timeout.js";

const servers: Server[] = [];

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

async function failure(promise: Promise<unknown>): Promise<(Error & { statusCode?: number }) | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error as Error & { statusCode?: number };
  }
}

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()!;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("externalApiTimeoutMs", () => {
  it("defaults to 20 seconds and accepts EXTERNAL_API_TIMEOUT_MS between 1000 and 120000", () => {
    expect(DEFAULT_EXTERNAL_API_TIMEOUT_MS).toBe(20_000);
    expect(externalApiTimeoutMs({})).toBe(20_000);
    expect(externalApiTimeoutMs({ EXTERNAL_API_TIMEOUT_MS: "5000" })).toBe(5_000);
    for (const bad of ["abc", "999", "120001", "2.5", "-1", ""]) {
      expect(externalApiTimeoutMs({ EXTERNAL_API_TIMEOUT_MS: bad })).toBe(20_000);
    }
  });
});

describe("fetchWithTimeout", () => {
  it("returns the upstream response when it answers in time", async () => {
    const url = await listen((_req, res) => res.end("ok"));
    const response = await fetchWithTimeout(url, {}, { label: "Test API", timeoutMs: 2_000 });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
  });

  it("passes method, headers and body through unchanged", async () => {
    const url = await listen((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => res.end(`${req.method}|${req.headers["x-test"]}|${body}`));
    });
    const response = await fetchWithTimeout(url, { method: "POST", headers: { "x-test": "1" }, body: "payload" }, { label: "Test API", timeoutMs: 2_000 });
    expect(await response.text()).toBe("POST|1|payload");
  });

  it("rejects with a 504 UpstreamTimeoutError when the upstream never answers", async () => {
    const url = await listen(() => undefined); // accepts the request and never responds
    const started = Date.now();
    const error = await failure(fetchWithTimeout(url, {}, { label: "Test API", timeoutMs: 200 }));
    expect(error instanceof UpstreamTimeoutError).toBe(true);
    expect(error?.statusCode).toBe(504);
    expect(error?.message).toBe("Test API request timed out after 200 ms");
    expect(Date.now() - started < 3_000).toBe(true);
  });

  it("also bounds a response whose body stalls after the headers", async () => {
    const url = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("partial"); // headers sent, body never finished
    });
    const started = Date.now();
    const response = await fetchWithTimeout(url, {}, { label: "Test API", timeoutMs: 300 });
    const error = await failure(response.text());
    expect(error?.name).toBe("TimeoutError");
    expect(Date.now() - started < 3_000).toBe(true);
  });

  it("leaves an abort requested by the caller untouched (not reported as a timeout)", async () => {
    const url = await listen(() => undefined);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const error = await failure(fetchWithTimeout(url, { signal: controller.signal }, { label: "Test API", timeoutMs: 5_000 }));
    expect(error instanceof UpstreamTimeoutError).toBe(false);
    expect(error?.name).toBe("AbortError");
  });
});
