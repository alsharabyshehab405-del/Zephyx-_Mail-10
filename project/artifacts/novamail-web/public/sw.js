const CACHE_VERSION = "__BUILD_CACHE_VERSION__";
const CACHE_PREFIX = "zephyx-mail-";
const CACHE_NAME = `${CACHE_PREFIX}shell-${CACHE_VERSION}`;
const SHELL = ["/", "/manifest.webmanifest", "/favicon.svg", "/brand-mark.svg"];
let cacheEpoch = 0;
let cacheWrites = Promise.resolve();

async function deleteCaches(keepCurrent = false) {
  await Promise.all((await caches.keys())
    .filter((name) => name.startsWith(CACHE_PREFIX) && (!keepCurrent || name !== CACHE_NAME))
    .map((name) => caches.delete(name)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(deleteCaches(true).then(() => self.clients.claim()));
});

function isShellRequest(request) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin ||
      request.headers.has("authorization") || request.credentials === "include" ||
      url.pathname === "/api" || url.pathname.startsWith("/api/") || url.search) return false;
  return SHELL.includes(url.pathname) ||
    /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|ttf|png|jpe?g|webp|svg|ico)$/.test(url.pathname);
}

self.addEventListener("fetch", (event) => {
  if (!isShellRequest(event.request)) return;
  const epoch = cacheEpoch;
  const response = fetch(event.request).then((result) => {
    if (result.ok && !result.redirected && result.type !== "opaque" &&
        !/no-store|private/i.test(result.headers.get("cache-control") || "")) {
      const copy = result.clone();
      cacheWrites = cacheWrites.then(async () => {
        if (epoch !== cacheEpoch) return;
        const cache = await caches.open(CACHE_NAME);
        await cache.put(event.request, copy);
      }).catch(() => undefined);
    }
    return result;
  }).catch(async () => {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(event.request)) || Response.error();
  });
  event.respondWith(response);
  event.waitUntil(response.then(() => cacheWrites));
});

function safeNotificationPayload(raw) {
  const payload = raw && typeof raw === "object" ? raw : {};
  const emailId = typeof payload.emailId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(payload.emailId) ? payload.emailId : null;
  const route = "/folder/inbox";
  return {
    title: typeof payload.title === "string" ? payload.title.slice(0, 120) : "Zephyx Mail",
    body: typeof payload.summary === "string" ? payload.summary.slice(0, 180) : "You have a new mail update",
    route,
    emailId,
  };
}

self.addEventListener("push", (event) => {
  let raw = {};
  try { raw = event.data?.json() ?? {}; } catch { /* Show a generic update. */ }
  const data = raw?.data ?? raw;
  event.waitUntil((async () => {
    const payload = safeNotificationPayload(data);
    const account = data.account || "local";
    if (data.userId && payload.emailId) {
      const cache = await caches.open("mail-alert-options-v1");
      async function rule(...parts) {
        const key = "/_mail_alert_rules/" + [data.userId, ...parts].map(encodeURIComponent).join("/");
        return (await cache.match(key))?.text();
      }
      const [mode, mute, quiet] = await Promise.all([
        rule("account", account), rule("thread", account, data.thread || payload.emailId), rule("quiet")
      ]);
      const [start, end] = (quiet || "").split("/");
      const now = new Date().toTimeString().slice(0, 5);
      if (mode === "off" || (mode === "important" && data.important !== "true") || mute === "on" ||
          (start && end && (start < end ? now >= start && now < end : now >= start || now < end))) return;
    }
    const arabic = self.navigator.language.startsWith("ar");
    const actions = payload.emailId ? [
      { action: "reply", title: arabic ? "رد" : "Reply" },
      { action: "archive", title: arabic ? "أرشفة" : "Archive" },
      { action: "read", title: arabic ? "تحديد كمقروء" : "Mark read" },
    ].slice(0, self.Notification?.maxActions ?? 2) : [];
    await self.registration.showNotification(payload.title, {
      body: [data.accountLabel, payload.body].filter(Boolean).join(" · "),
      data: { emailId: payload.emailId, account, owner: data.userId },
      tag: payload.emailId ? "email-" + payload.emailId : "mail-update", actions
    });
  })());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "CLEAR_CACHES") {
    cacheEpoch += 1;
    event.waitUntil(cacheWrites.then(() => deleteCaches()).then(() => {
      event.ports[0]?.postMessage({ type: "CACHES_CLEARED" });
    }));
    return;
  }
  if (event.data?.type === "SHOW_NOTIFICATION" && self.registration.showNotification) {
    const payload = safeNotificationPayload(event.data);
    event.waitUntil(self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { route: payload.route, emailId: payload.emailId },
    }));
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { emailId, account, owner } = event.notification.data ?? {};
  const url = new URL("/folder/inbox", self.location.origin);
  if (emailId && /^[A-Za-z0-9_-]{1,128}$/.test(emailId)) {
    url.searchParams.set("email", emailId);
    url.searchParams.set("pushAction", event.action || "open");
    if (account) url.searchParams.set("mailbox", account);
    if (owner) url.searchParams.set("owner", owner);
  }
  event.waitUntil((async () => {
    if (owner && emailId && ["reply", "archive", "read"].includes(event.action)) {
      const receipt = crypto.randomUUID();
      const cache = await caches.open("mail-alert-clicks-v1");
      for (const request of await cache.keys()) {
        const cached = await cache.match(request);
        if (!cached || Number(cached.headers.get("Expires-At")) < Date.now()) await cache.delete(request);
      }
      await cache.put("/_alert_click/" + receipt, new Response(JSON.stringify({ owner, emailId, action: event.action }),
        { headers: { "Expires-At": String(Date.now() + 120000) } }));
      url.searchParams.set("receipt", receipt);
    }
    await self.clients.openWindow(url.href);
  })());
});
