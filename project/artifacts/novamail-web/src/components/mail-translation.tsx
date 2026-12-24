import { useEffect, useRef, useState, type ReactNode } from "react";
import { Languages } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { featureRequest } from "@/lib/feature-api";
import { LOCALE_OPTIONS, isRtlLocale, type Locale } from "@/lib/i18n-config";

type MailTranslationProps = { text?: string | null; children: ReactNode };

export function MailTranslation({ text, children }: MailTranslationProps) {
  const { locale } = useI18n();
  const [target, setTarget] = useState<Locale>(locale);
  if (!text?.trim()) return <>{children}</>;
  return <MailTranslationContent key={text} text={text} target={target} setTarget={setTarget}>
    {children}
  </MailTranslationContent>;
}

function MailTranslationContent({ text, children, target, setTarget }: {
  text: string; children: ReactNode; target: Locale; setTarget: (value: Locale) => void;
}) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [original, setOriginal] = useState(true);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => { request.current?.abort(); request.current = null; };
  }, []);
  const tooLong = text.length > 12000;
  function close() {
    request.current?.abort(); request.current = null;
    setOpen(false); setOriginal(true); setBusy(false); setError("");
  }
  async function translate() {
    if (request.current || tooLong) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError("");
    try {
      const data = await featureRequest<{ state: string; text: string | null }>("/ai/translate-mail", {
        method: "POST", signal: controller.signal, body: JSON.stringify({ target, text, consentGranted: true }),
      });
      if (controller.signal.aborted) return;
      if (data.state === "NOT_CONFIGURED") setError(t("email.aiNotConfigured"));
      else if (data.state === "READY" && data.text?.trim()) {
        setResult(data.text); setOriginal(false);
      } else setError(t("common.error"));
    } catch {
      if (!controller.signal.aborted) setError(t("common.error"));
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }
  return <>
    <section className="min-w-0 rounded-xl border bg-card px-3" dir={isRtlLocale(locale) ? "rtl" : "ltr"}>
      <button type="button" aria-expanded={open} onClick={() => open ? close() : setOpen(true)}
        className="flex min-h-11 w-full items-center gap-2 text-sm font-semibold">
        <Languages className="size-4"/>{t("ai.translateLabel")}
        <span aria-hidden="true" className="ms-auto">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="grid min-w-0 gap-3 border-t py-3 text-sm">
        <select aria-label={t("ai.translateLabel")} disabled={busy} value={target}
          className="h-11 min-w-0 rounded-lg border bg-background px-2"
          onChange={e => { setTarget(e.target.value as Locale); setResult(""); setOriginal(true); setError(""); }}>
          {LOCALE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {tooLong ? <p>{t("provider.translationLimit")}</p> : result ?
          <button type="button" className="min-h-11 rounded-lg border" onClick={() => setOriginal(v => !v)}>
            {original ? t("ai.translateLabel") : t("provider.originalText")}
          </button> : <>
          <p className="text-xs leading-relaxed text-muted-foreground">{t("provider.translationConsent")}</p>
          <button type="button" disabled={busy} onClick={() => void translate()}
            className="min-h-11 rounded-lg bg-primary px-3 text-primary-foreground disabled:opacity-60">
            {busy ? t("common.loading") : t("ai.translateLabel")}
          </button>
          {busy && <button type="button" onClick={close}>{t("common.cancel")}</button>}
        </>}
        {error && <p role="alert">{error}</p>}
      </div>}
    </section>
    {original ? children : <article role="status" lang={target} dir={isRtlLocale(target) ? "rtl" : "ltr"}
      className="novamail-reader-body-card whitespace-pre-wrap text-start leading-7 [overflow-wrap:anywhere]">{result}</article>}
  </>;
}
