import { useState } from "react";
import { Bell, BellOff, CheckCircle2, ShieldCheck } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { registerFirebaseWebPush } from "@/lib/firebase-messaging";

export default function DesktopNotifications() {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<"idle" | "success" | "denied" | "error">("idle");
  const [message, setMessage] = useState("");

  const enableNotifications = async () => {
    setLoading(true);
    setStatus("idle");
    setMessage("");

    try {
      const token = localStorage.getItem("novamail-access");

      if (!token) {
        throw new Error("Authentication is required to enable notifications.");
      }

      if (!("Notification" in window)) {
        throw new Error("Browser notifications are not supported.");
      }

      if (Notification.permission === "denied") {
        setStatus("denied");
        setMessage("Notification permission is blocked in the browser.");
        return;
      }

      const result = await registerFirebaseWebPush(token);

      if (result?.permission === "denied") {
        setStatus("denied");
        setMessage("Notification permission was denied.");
        return;
      }

      setStatus("success");
      setMessage("Desktop notifications are enabled successfully.");
    } catch (error) {
      const text =
        error instanceof Error
          ? error.message
          : String(error);

      console.error("Failed to enable desktop notifications:", error);
      setStatus("error");
      setMessage(text);
    } finally {
      setLoading(false);
    }
  };

  const permission =
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
              <Bell className="h-6 w-6" />
            </div>

            <div>
              <h1 className="text-2xl font-semibold">
                {t("navigation.desktopNotifications", {
                  defaultValue: "Desktop notifications",
                })}
              </h1>

              <p className="mt-1 text-sm text-slate-400">
                Get notified about new mail and important account activity.
              </p>
            </div>
          </div>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-xl">
            <div className="mb-5 flex items-center gap-3">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              <h2 className="font-semibold">Notification status</h2>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-slate-400">
                  Browser permission
                </span>

                <span
                  className={
                    permission === "granted"
                      ? "rounded-full bg-emerald-500/10 px-3 py-1 text-xs text-emerald-400"
                      : permission === "denied"
                        ? "rounded-full bg-red-500/10 px-3 py-1 text-xs text-red-400"
                        : "rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-300"
                  }
                >
                  {permission}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={enableNotifications}
              disabled={loading}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? (
                "Enabling..."
              ) : permission === "granted" ? (
                <>
                  <Bell className="h-4 w-4" />
                  Enable / refresh notifications
                </>
              ) : (
                <>
                  <Bell className="h-4 w-4" />
                  Enable desktop notifications
                </>
              )}
            </button>

            {message && (
              <div
                className={`mt-4 rounded-xl border p-3 text-sm ${
                  status === "success"
                    ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-300"
                    : status === "denied"
                      ? "border-red-500/20 bg-red-500/10 text-red-300"
                      : "border-amber-500/20 bg-amber-500/10 text-amber-300"
                }`}
              >
                {message}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-xl">
            <div className="mb-5 flex items-center gap-3">
              <BellOff className="h-5 w-5 text-slate-400" />
              <h2 className="font-semibold">What you can receive</h2>
            </div>

            <div className="space-y-4 text-sm text-slate-400">
              <div className="flex gap-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
                <span>New incoming email notifications.</span>
              </div>

              <div className="flex gap-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
                <span>Important account and security notifications.</span>
              </div>

              <div className="flex gap-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
                <span>Push notifications while Zephyx Mail is not active.</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
