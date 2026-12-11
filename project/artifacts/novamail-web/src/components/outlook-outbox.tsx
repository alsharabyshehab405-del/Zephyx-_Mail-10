import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { discardQueued, flushQueued, queuedFor, type QueuedMail } from "@/lib/outlook-outbox";

export function OutlookOutbox() {
  const {user} = useAuth();
  const {locale} = useI18n();
  const ar = locale.startsWith("ar");
  const [items,setItems] = useState<QueuedMail[]>([]);
  useEffect(() => {
    if (!user || !window.indexedDB) return;
    let active = true;
    const refresh = () => { void queuedFor(user.id).then(rows => { if (active) setItems(rows); }).catch(() => undefined); };
    const flush = () => { void flushQueued(user.id).catch(() => undefined); };
    refresh(); flush();
    window.addEventListener("online",flush);
    window.addEventListener("zephyx:outbox-change",refresh);
    const timer = window.setInterval(flush,30000);
    return () => { active=false;clearInterval(timer);window.removeEventListener("online",flush);window.removeEventListener("zephyx:outbox-change",refresh); };
  },[user?.id]);
  if (!user) return null;
  return <>{items.filter(mail => mail.owner === user.id).map(mail =>
    <div key={mail.id} role="status" className="flex items-center justify-between gap-2 px-3 py-1 text-sm">
      <span>{mail.problem ?? (ar ? "في انتظار الإرسال" : "Waiting to send")} · {mail.payload.subject}</span>
      <button onClick={() => void discardQueued(user.id,mail.id)}>{ar ? "إزالة من الانتظار" : "Remove from queue"}</button>
    </div>)}</>;
}
