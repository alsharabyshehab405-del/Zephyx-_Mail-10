import { getListEmailsQueryKey } from "../lib/api-client-react/src/generated/api";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createSessionQueryClient, clearSessionQueries } from "../artifacts/novamail-web/src/lib/session-query-client";
import { customFetch, resetAuthRequests, refreshAccessToken } from "../lib/api-client-react/src/custom-fetch";

test("scoped keys preserve read/write, partial invalidation and removal", async () => {
  const a = createSessionQueryClient("A");
  const b = createSessionQueryClient("B");
  const key = ["/api/emails", { folder: "inbox" }];
  a.setQueryData(key, "private-A");
  assert.equal(a.getQueryData(key), "private-A");
  assert.equal(b.getQueryData(key), undefined);
  assert.deepEqual(a.getQueryCache().getAll()[0].queryKey, [...key, { sessionUserId: "A" }]);
  await a.invalidateQueries({ queryKey: ["/api/emails"] });
  assert.equal(a.getQueryState(key)?.isInvalidated, true);
  a.setQueriesData({ queryKey: ["/api/emails"] }, () => "updated-A");
  assert.equal(a.getQueryData(key), "updated-A");
  a.removeQueries({ queryKey: ["/api/emails"] });
  assert.equal(a.getQueryData(key), undefined);
  a.clear(); b.clear();
});

test("cancel precedes clear, aborts in-flight reads and blocks late cache writes", async () => {
  const a = createSessionQueryClient("A");
  let signal: AbortSignal | undefined;
  let release!: (value: string) => void;
  const pending = a.fetchQuery({ queryKey: ["mail"], queryFn: (context) => {
    signal = context.signal;
    return new Promise<string>((resolve) => { release = resolve; });
  } }).catch(() => undefined);
  await clearSessionQueries(a);
  assert.equal(signal?.aborted, true);
  release("private-A");
  await pending;
  a.setQueryData(["mail"], "late-mutation-A");
  assert.equal(a.getQueryCache().getAll().length, 0);
  const b = createSessionQueryClient("B");
  assert.equal(b.getQueryData(["mail"]), undefined);
  b.clear();
});

test("customFetch propagates cancellation and discards a late response", async () => {
  const originalFetch = globalThis.fetch;
  let release!: (value: Response) => void;
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>((resolve) => { release = resolve; });
  };
  try {
    const request = customFetch("/api/emails");
    await new Promise((resolve) => setTimeout(resolve, 0));
    resetAuthRequests();
    assert.equal(signal?.aborted, true);
    release(Response.json({ private: "A" }));
    await assert.rejects(request, { name: "AbortError" });
  } finally { globalThis.fetch = originalFetch; resetAuthRequests(); }
});

test("a refresh finishing after logout cannot resurrect stored credentials", async () => {
  const originalFetch = globalThis.fetch;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map([["novamail-refresh", "old-A"]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  let release!: (value: Response) => void;
  globalThis.fetch = async () => new Promise<Response>((resolve) => { release = resolve; });
  try {
    const request = refreshAccessToken();
    resetAuthRequests();
    values.clear();
    release(Response.json({ accessToken: "late-A", refreshToken: "late-refresh-A" }));
    await assert.rejects(request, { name: "AbortError" });
    assert.equal(values.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
    resetAuthRequests();
  }
});

test("worker excludes Authorization, include credentials, all API and non-shell paths", () => {
  const handlers = new Map<string, (event: unknown) => void>();
  vm.runInNewContext(readFileSync("artifacts/novamail-web/public/sw.js", "utf8"), {
    self: { location: { origin: "https://mail.test" }, addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler) },
    URL, Response,
  });
  for (const request of [
    new Request("https://mail.test/api"),
    new Request("https://mail.test/api/emails"),
    new Request("https://mail.test/private"),
    new Request("https://mail.test/manifest.webmanifest", { headers: { Authorization: "Bearer A" } }),
    new Request("https://mail.test/favicon.svg", { credentials: "include" }),
    new Request("https://mail.test.evil/manifest.webmanifest"),
  ]) {
    handlers.get("fetch")!({ request, respondWith: () => assert.fail(`Intercepted ${request.url}`) });
  }
});

test("worker upgrade and logout purge caches, including a pending pre-logout write", async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const stores = new Map<string, Map<string, Response>>([
    ["zephyx-mail-shell-v5", new Map([["/api/emails", new Response("private-A")]])],
    ["another-old-cache", new Map()],
  ]);
  let release!: (response: Response) => void;
  let claimed = false;
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const data = stores.get(name)!;
      return {
        put: async (request: Request, response: Response) => { data.set(request.url, response); },
        match: async (request: Request) => data.get(request.url),
      };
    },
  };
  vm.runInNewContext(readFileSync("artifacts/novamail-web/public/sw.js", "utf8"), {
    self: {
      location: { origin: "https://mail.test" },
      clients: { claim: async () => { claimed = true; } },
      addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
    },
    caches, URL, Response,
    fetch: () => new Promise<Response>((resolve) => { release = resolve; }),
  });
  let activation!: Promise<void>;
  handlers.get("activate")!({ waitUntil: (promise: Promise<void>) => { activation = promise; } });
  await activation;
  assert.equal(claimed, true);
  assert.deepEqual(await caches.keys(), ["another-old-cache"]);
  let pending!: Promise<Response>;
  let write!: Promise<void>;
  handlers.get("fetch")!({
    request: new Request("https://mail.test/manifest.webmanifest"),
    respondWith: (promise: Promise<Response>) => { pending = promise; },
    waitUntil: (promise: Promise<void>) => { write = promise; },
  });
  let cleanup!: Promise<void>;
  let acknowledged = false;
  handlers.get("message")!({
    data: { type: "CLEAR_CACHES" },
    ports: [{ postMessage: () => { acknowledged = true; } }],
    waitUntil: (promise: Promise<void>) => { cleanup = promise; },
  });
  await cleanup;
  release(new Response("safe-shell"));
  await pending; await write;
  assert.equal(acknowledged, true);
  assert.deepEqual(await caches.keys(), ["another-old-cache"]);
});


test("generated invalidation key matches every mailbox variant in each client of the same user", async () => {
  const sessions = [createSessionQueryClient("A"), createSessionQueryClient("A")];
  const keys = [getListEmailsQueryKey({ folder: "inbox" }), getListEmailsQueryKey({ folder: "sent" })];
  for (const client of sessions) {
    for (const key of keys) client.setQueryData(key, "mail-A");
    await client.invalidateQueries({ queryKey: getListEmailsQueryKey() });
    for (const key of keys) assert.equal(client.getQueryState(key)?.isInvalidated, true);
    client.clear();
  }
});

test("AbortSignal.any fallback supports caller abort, logout and already-aborted signals", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
  const originalFetch = globalThis.fetch;
  Object.defineProperty(AbortSignal, "any", { configurable: true, value: undefined });
  try {
    for (const mode of ["caller", "logout", "already"]) {
      const caller = new AbortController();
      let received: AbortSignal | null | undefined;
      let release!: (response: Response) => void;
      globalThis.fetch = async (_url, init) => {
        received = init?.signal;
        return new Promise<Response>((resolve) => { release = resolve; });
      };
      if (mode === "already") caller.abort();
      const pending = customFetch("/api/emails", { signal: caller.signal });
      const rejected = assert.rejects(pending, { name: "AbortError" });
      if (mode !== "already") {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (mode === "caller") caller.abort(); else resetAuthRequests();
        assert.equal(received?.aborted, true);
        release(Response.json({ owner: "A" }));
      }
      await rejected;
      resetAuthRequests();
    }
  } finally {
    Object.defineProperty(AbortSignal, "any", descriptor);
    globalThis.fetch = originalFetch;
  }
});
