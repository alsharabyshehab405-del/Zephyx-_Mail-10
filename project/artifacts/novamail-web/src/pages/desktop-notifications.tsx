import { MailAlertOptions } from "@/components/mail-alert-options";
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/use-i18n";
import { accessToken, featureRequest } from "@/lib/feature-api";
import { registerFirebaseWebPush } from "@/lib/firebase-messaging";

type Preferences = { pushEnabled: boolean; showPreview: boolean };
const path = "/notifications/preferences";
function browserPermission() {
  return window.isSecureContext && "serviceWorker" in navigator && "Notification" in window
    ? Notification.permission : "unsupported";
}

export default function DesktopNotifications() {
  const { t } = useI18n();
  const label = (key: string) => t("pushSettings." + key);
  const [permission, setPermission] = useState(browserPermission);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [registered, setRegistered] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const refresh = () => setPermission(browserPermission());
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    featureRequest<Preferences>(path, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setPrefs(result); })
      .catch(() => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  async function enable() {
    const token = accessToken();
    if (!token) { setNotice("login"); return; }
    setBusy(true);
    setRegistered(false);
    try {
      const result = await registerFirebaseWebPush(token);
      setRegistered(result.status === "registered");
      setNotice(result.status === "registered" ? "registered" : result.permission);
    } catch {
      setNotice("registerError");
    } finally {
      setPermission(browserPermission());
      setBusy(false);
    }
  }

  async function toggle(key: keyof Preferences) {
    if (!prefs) return;
    setBusy(true);
    try {
      const updated = await featureRequest<Preferences>(path, {
        method: "PATCH", body: JSON.stringify({ [key]: !prefs[key] }),
      });
      setPrefs(updated);
      setNotice("saved");
    } catch { setNotice("saveError"); }
    finally { setBusy(false); }
  }

  async function testDisplay() {
    setBusy(true);
    try {
      const worker = await navigator.serviceWorker.getRegistration();
      if (!worker?.active) throw new Error("Inactive worker");
      await worker.showNotification("Zephyx Mail", { body: label("example"), tag: "zephyx-local-test" });
      setNotice("tested");
    } catch { setNotice("testError"); }
    finally { setBusy(false); }
  }

  const button = "rounded-lg bg-indigo-600 px-4 py-2 text-white disabled:opacity-50";
  return <main className="mx-auto max-w-xl space-y-5 p-4">
    <h1 className="text-2xl font-semibold">{label("title")}</h1>
    <section className="space-y-4 rounded-xl border p-4">
      <h2 className="font-semibold">{label("device")}</h2>
      <p>{label(permission)}</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || permission === "unsupported" || permission === "denied"} onClick={enable}>
          {label(registered ? "refresh" : "enable")}
        </button>
        <button className={button} disabled={busy || permission !== "granted"} onClick={testDisplay}>{label("test")}</button>
      </div>
    </section>
    <section className="space-y-4 rounded-xl border p-4">
      <h2 className="font-semibold">{label("account")}</h2>
      {prefs ? (["pushEnabled", "showPreview"] as const).map(key =>
        <label key={key} className="flex items-center gap-3">
          <input type="checkbox" checked={prefs[key]} disabled={busy} onChange={() => toggle(key)} />
          {label(key)}
        </label>
      ) : loadFailed ? <button className={button} onClick={() => { setLoadFailed(false); setAttempt(a => a + 1); }}>{label("retry")}</button> : <p>{label("loading")}</p>}
    </section>
    <MailAlertOptions />
    <p role="status" aria-live="polite">{notice && label(notice)}</p>
  </main>;
}
