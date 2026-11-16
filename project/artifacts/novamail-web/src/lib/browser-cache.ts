const CACHE_PREFIX = "zephyx-mail-";

export async function clearBrowserCaches(): Promise<void> {
  if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
    // Older workers may not understand the message. Always perform local cleanup too.
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      const finish = () => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve();
      };
      const timeout = setTimeout(finish, 1500);
      channel.port1.onmessage = finish;
      navigator.serviceWorker.controller!.postMessage({ type: "CLEAR_CACHES" }, [channel.port2]);
    });
  }
  if ("caches" in window) {
    await Promise.all((await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)));
  }
}
