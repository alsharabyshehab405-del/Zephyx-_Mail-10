const CACHE_VERSION = "0f83e2c79dbdc9a790a2c2e41a2cf0ba0ef93c22efd92bf719f7197e5f7c2597";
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
  const route = emailId ? `/inbox/${encodeURIComponent(emailId)}` : "/inbox";
  return {
    title: typeof payload.title === "string" ? payload.title.slice(0, 120) : "Zephyx Mail",
    body: typeof payload.summary === "string" ? payload.summary.slice(0, 180) : "You have a new mail update",
    route,
    emailId,
  };
}

self.addEventListener("push", (event) => {
  const raw = event.data ? event.data.json() : {};
  const payload = safeNotificationPayload(raw);
  event.waitUntil(self.registration.showNotification(payload.title, {
    body: payload.body,
    data: { route: payload.route, emailId: payload.emailId },
    tag: payload.emailId ? `email-${payload.emailId}` : "mail-update",
  }));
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
  const route = typeof event.notification.data?.route === "string" && event.notification.data.route.startsWith("/") ? event.notification.data.route : "/inbox";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    const client = clients.find((candidate) => "focus" in candidate);
    return client ? client.navigate(route).then(() => client.focus()) : self.clients.openWindow(route);
  }));
});
