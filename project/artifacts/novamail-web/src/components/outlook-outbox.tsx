import { Link } from "wouter";
import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { flushQueued, queuedFor, type QueuedMail } from "@/lib/outlook-outbox";

export function OutlookOutbox() {
  const {user} = useAuth();
  const ownerId = user?.id;
  const { t } = useI18n();
  const [items,setItems] = useState<QueuedMail[]>([]);
  useEffect(() => {
    if (!ownerId || !window.indexedDB) return;
    let active = true;
    const refresh = () => { void queuedFor(ownerId).then(rows => { if (active) setItems(rows); }).catch(() => undefined); };
    const flush = () => { void flushQueued(ownerId).catch(() => undefined); };
    refresh(); flush();
    window.addEventListener("online",flush);
    window.addEventListener("zephyx:outbox-change",refresh);
    const timer = window.setInterval(flush,30000);
    return () => { active=false;clearInterval(timer);window.removeEventListener("online",flush);window.removeEventListener("zephyx:outbox-change",refresh); };
  }, [ownerId]);
  if (!user) return null;
  const mine=items.filter(mail=>mail.owner===user.id);
  if(!mine.length)return null;
  return <Link href="/outbox" className="block bg-primary/10 px-3 py-1 text-center text-sm text-primary">
    {t("provider.outbox")} · {mine.length} — {mine.some(m=>m.problem)?t("provider.checkSent"):t("provider.queued")}
  </Link>;
}
