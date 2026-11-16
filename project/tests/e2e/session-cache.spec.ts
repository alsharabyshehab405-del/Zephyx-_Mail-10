import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/stage1-harness", (route) => route.fulfill({
    contentType: "text/html",
    body: `<div id="root"></div><div id="logout-status"></div><pre id="cache-status"></pre>
      <script type="module">
        import RefreshRuntime from '/@react-refresh';
        RefreshRuntime.injectIntoGlobalHook(window);
        window.$RefreshReg$ = () => {};
        window.$RefreshSig$ = () => (type) => type;
        window.__vite_plugin_react_preamble_installed__ = true;
        await import('/tests/session-harness.tsx');
      </script>`,
  }));
  await page.route("**/api/emails", (route) => route.fulfill({
    json: { owner: route.request().headers().authorization?.replace("Bearer ", "") },
  }));
  await page.goto("/stage1-harness");
  await expect(page.getByRole("button", { name: "Login A" })).toBeVisible();
});

test("A → logout → B online; existing invalidation/removal keys still work", async ({ page }) => {
  let requests = 0;
  page.on("request", (request) => { if (request.url().endsWith("/api/emails")) requests += 1; });
  await page.getByRole("button", { name: "Login A" }).click();
  await expect(page.getByTestId("mail")).toHaveText("A");
  await page.getByRole("button", { name: "Inspect" }).click();
  await expect(page.locator("#cache-status")).toContainText('"sessionUserId":"A"');
  const before = requests;
  await page.getByRole("button", { name: "Invalidate" }).click();
  await expect.poll(() => requests).toBeGreaterThan(before);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Inspect" }).click();
  await expect(page.locator("#cache-status")).toHaveText("[]");
  await page.getByRole("button", { name: "Logout", exact: true }).click();
  await expect(page.locator("#logout-status")).toHaveText("cleanup-complete");
  await page.getByRole("button", { name: "Login B" }).click();
  await expect(page.getByTestId("mail")).toHaveText("B");
  await page.getByRole("button", { name: "Inspect" }).click();
  await expect(page.locator("#cache-status")).not.toContainText('"A"');
});

test("A → logout → B offline never shows A, then recovers B online", async ({ page, context }) => {
  await page.getByRole("button", { name: "Login A" }).click();
  await expect(page.getByTestId("mail")).toHaveText("A");
  await page.getByRole("button", { name: "Logout", exact: true }).click();
  await expect(page.locator("#logout-status")).toHaveText("cleanup-complete");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Login B" }).click();
  await expect(page.getByTestId("account")).toHaveText("B");
  await expect(page.getByTestId("mail")).toHaveText("empty");
  await context.setOffline(false);
  await page.getByRole("button", { name: "Invalidate" }).click();
  await expect(page.getByTestId("mail")).toHaveText("B");
});

test("worker upgrade removes old caches; auth/non-shell requests never enter Cache Storage", async ({ page }) => {
  await page.evaluate(async () => {
    await caches.open("foreign-app-cache");
    const old = await caches.open("zephyx-mail-shell-v5");
    await old.put("/api/emails", new Response("PRIVATE_A"));
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
    });
  });
  await expect.poll(() => page.evaluate(() => caches.keys())).not.toContain("zephyx-mail-shell-v5");
  await page.evaluate(async () => {
    await fetch("/api/emails", { headers: { Authorization: "Bearer A" } });
    await fetch("/manifest.webmanifest?auth-test", { headers: { Authorization: "Bearer A" } });
    await fetch("/favicon.svg?include-test", { credentials: "include" });
    await fetch("/login");
  });
  const urls = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (name) =>
    (await (await caches.open(name)).keys()).map((request) => request.url),
  ))).flat());
  expect(urls.some((url) => /api\/|auth-test|include-test|\/login/.test(url))).toBe(false);
  await page.getByRole("button", { name: "Logout", exact: true }).click();
  await expect(page.locator("#logout-status")).toHaveText("cleanup-complete");
  expect(await page.evaluate(() => caches.keys())).toEqual(["foreign-app-cache"]);
});

test("a delayed request from A cannot populate B's cache after logout", async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  let finished!: () => void;
  const oldRequestFinished = new Promise<void>((resolve) => { finished = resolve; });
  await page.route("**/api/emails", async (route) => {
    const owner = route.request().headers().authorization?.replace("Bearer ", "");
    if (owner === "A") await delayed;
    await route.fulfill({ json: { owner } }).catch(() => undefined);
    if (owner === "A") finished();
  });
  const started = page.waitForRequest((request) => request.url().endsWith("/api/emails"));
  await page.getByRole("button", { name: "Login A" }).click();
  await started;
  await page.getByRole("button", { name: "Logout", exact: true }).click();
  await expect(page.locator("#logout-status")).toHaveText("cleanup-complete");
  await page.getByRole("button", { name: "Login B" }).click();
  await expect(page.getByTestId("mail")).toHaveText("B");
  release();
  await oldRequestFinished;
  await page.getByRole("button", { name: "Inspect" }).click();
  await expect(page.locator("#cache-status")).not.toContainText('"A"');
  await expect(page.getByTestId("mail")).toHaveText("B");
});

test("live SW: A → API → logout → B → offline leaves no API or A content in Cache Storage", async ({ page, context }) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
    });
  });
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
  await page.getByRole("button", { name: "Login A" }).click();
  await expect(page.getByTestId("mail")).toHaveText("A");
  await page.getByRole("button", { name: "Logout", exact: true }).click();
  await expect(page.locator("#logout-status")).toHaveText("cleanup-complete");
  await page.getByRole("button", { name: "Login B" }).click();
  await expect(page.getByTestId("mail")).toHaveText("B");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Invalidate" }).click();
  await expect(page.getByTestId("mail")).toHaveText("B");
  const entries = await page.evaluate(async () => {
    const result: { url: string; body: string }[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        result.push({ url: request.url, body: await (await cache.match(request))!.text() });
      }
    }
    return result;
  });
  expect(entries.some((entry) => new URL(entry.url).pathname.startsWith("/api"))).toBe(false);
  expect(entries.some((entry) => /"owner"\s*:\s*"A"|PRIVATE_A/.test(entry.body))).toBe(false);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
});
