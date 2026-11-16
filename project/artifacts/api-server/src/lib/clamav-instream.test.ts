import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ClamAvInstreamScanner } from "./clamav-instream.js";

const servers: net.Server[] = [];

/** A fake clamd that, like the real one, only accepts a NUL-terminated zINSTREAM command followed by length-prefixed chunks. */
async function fakeClamd(reply: string): Promise<{ port: number; received: Buffer[] }> {
  const received: Buffer[] = [];
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      const nul = buffer.indexOf(0);
      if (nul < 0) return;
      if (buffer.subarray(0, nul).toString("latin1") !== "zINSTREAM") {
        socket.end("UNKNOWN COMMAND\0");
        return;
      }
      const rest = buffer.subarray(nul + 1);
      if (rest.length < 4) return;
      const size = rest.readUInt32BE(0);
      if (rest.length < 4 + size + 4) return;
      received.push(Buffer.from(rest.subarray(4, 4 + size)));
      expect(rest.readUInt32BE(4 + size)).toBe(0); // zero-length terminator chunk
      socket.end(reply);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as net.AddressInfo).port, received };
}

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("ClamAvInstreamScanner", () => {
  it("sends a real zINSTREAM<NUL> command and the payload, and reads a clean reply", async () => {
    const clamd = await fakeClamd("stream: OK\0");
    const result = await new ClamAvInstreamScanner("127.0.0.1", clamd.port).scan(Buffer.from("safe content"));
    expect(result).toEqual({ clean: true });
    expect(clamd.received.length).toBe(1);
    expect(clamd.received[0]!.toString()).toBe("safe content");
  });

  it("reports an infected file with the signature name", async () => {
    const clamd = await fakeClamd("stream: Win.Test.EICAR_HDB-1 FOUND\0");
    const result = await new ClamAvInstreamScanner("127.0.0.1", clamd.port).scan(Buffer.from("x"));
    expect(result.clean).toBe(false);
    expect(result.reason).toBe("stream: Win.Test.EICAR_HDB-1 FOUND");
  });

  it("still accepts the newline-terminated OK reply used by the existing test", async () => {
    const clamd = await fakeClamd("stream: OK\n");
    expect(await new ClamAvInstreamScanner("127.0.0.1", clamd.port).scan(Buffer.from("safe"))).toEqual({ clean: true });
  });

  it("does not mistake words that merely contain 'ok' for a clean reply", async () => {
    const clamd = await fakeClamd("Heuristics.Broken.Executable\0");
    let error: Error | undefined;
    try {
      await new ClamAvInstreamScanner("127.0.0.1", clamd.port).scan(Buffer.from("x"));
    } catch (caught) {
      error = caught as Error;
    }
    expect(error?.message).toBe("ClamAV returned an invalid response");
  });

  it("fails closed on an ERROR reply", async () => {
    const clamd = await fakeClamd("INSTREAM size limit exceeded. ERROR\0");
    let error: Error | undefined;
    try {
      await new ClamAvInstreamScanner("127.0.0.1", clamd.port).scan(Buffer.from("x"));
    } catch (caught) {
      error = caught as Error;
    }
    expect(error instanceof Error).toBe(true);
  });
});
