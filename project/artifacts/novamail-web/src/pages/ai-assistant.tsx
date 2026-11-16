import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clipboard,
  FileEdit,
  Languages,
  Loader2,
  MessageCircleReply,
  PenLine,
  RefreshCw,
  RotateCcw,
  Sparkles,
  WandSparkles,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { aiWrite, type AiWriteOperation } from "@/lib/feature-api";
import { useI18n } from "@/hooks/use-i18n";
import type { Locale } from "@/lib/i18n-config";

const tools = [
  { id: "draft" as const, icon: PenLine },
  { id: "rephrase" as const, icon: WandSparkles },
  { id: "shorten" as const, icon: Zap },
  { id: "quick_reply" as const, icon: MessageCircleReply },
  { id: "professional" as const, icon: FileEdit },
  { id: "translate" as const, icon: Languages },
];

type ToolId = (typeof tools)[number]["id"];
type Tone = "professional" | "friendly" | "concise" | "formal";

const languageNames: Record<Locale, string> = {
  ar: "Arabic",
  de: "German",
  en: "English",
  es: "Spanish",
  fr: "French",
  hi: "Hindi",
  id: "Indonesian",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  pt: "Portuguese",
  ru: "Russian",
  tr: "Turkish",
  ur: "Urdu",
  "zh-CN": "Chinese",
};

const toolOperation: Record<ToolId, AiWriteOperation> = {
  draft: "draft",
  rephrase: "rephrase",
  shorten: "shorten",
  quick_reply: "quick_reply",
  professional: "professional",
  translate: "translate",
};

export default function AiAssistant() {
  const { t, locale } = useI18n();
  const [, setLocation] = useLocation();
  const [tool, setTool] = useState<ToolId>("draft");
  const [instruction, setInstruction] = useState("");
  const [context, setContext] = useState("");
  const [language, setLanguage] = useState<Locale>(locale);
  const [tone, setTone] = useState<Tone>("professional");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lastRequest, setLastRequest] = useState<{ operation: AiWriteOperation; instruction: string; context: string } | null>(null);

  const selectedTool = useMemo(() => tools.find((item) => item.id === tool) ?? tools[0], [tool]);
  const canRun = Boolean(instruction.trim() || context.trim()) && !busy;

  const toolLabel = (id: ToolId) => t(`ai.${id === "quick_reply" ? "quickReply" : id}Label`);
  const toolDescription = (id: ToolId) => t(`ai.${id === "quick_reply" ? "quickReply" : id}Description`);

  const buildRequest = (inputInstruction: string, inputContext: string) => {
    const languageInstruction = `${t("ai.outputLanguageInstruction")}: ${languageNames[language]}`;
    const toneInstruction = `${t("ai.toneInstruction")}: ${tone}`;
    const finalInstruction = [inputInstruction.trim(), languageInstruction, toneInstruction].filter(Boolean).join("\n");
    return { operation: toolOperation[tool], instruction: finalInstruction, context: inputContext };
  };

  const runRequest = async (request: { operation: AiWriteOperation; instruction: string; context: string }) => {
    setBusy(true);
    setError(false);
    setCopied(false);
    try {
      const response = await aiWrite(request);
      if (response.state === "NOT_CONFIGURED") {
        setResult(t("ai.notConfigured"));
      } else {
        setResult(response.text ?? t("ai.noResponse"));
      }
      setLastRequest(request);
    } catch {
      setResult("");
      setError(true);
      setLastRequest(request);
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!canRun) return;
    await runRequest(buildRequest(instruction, context));
  };

  const regenerate = async () => {
    if (!lastRequest || busy) return;
    await runRequest(lastRequest);
  };

  const copyResult = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <main className="min-h-screen overflow-x-hidden bg-background pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-10">
      <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 md:px-8 md:py-8">
        <header className="rounded-2xl border bg-card/70 p-4 shadow-sm sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="mb-2 inline-flex items-center gap-2 rounded-full border bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("ai.badge")}</span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t("ai.title")}</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{t("ai.subtitle")}</p>
            </div>
            <Button variant="outline" className="shrink-0 self-start sm:self-center" onClick={() => setLocation("/")}>
              <ArrowLeft className="me-2 h-4 w-4" aria-hidden="true" />
              {t("ai.backToInbox")}
            </Button>
          </div>
        </header>

        <section className="mt-6" aria-labelledby="ai-tools-heading">
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h2 id="ai-tools-heading" className="text-base font-semibold">{t("ai.quickTools")}</h2>
              <p className="mt-1 text-xs text-muted-foreground">{t("ai.quickToolsDescription")}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            {tools.map(({ id, icon: Icon }) => {
              const active = tool === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTool(id)}
                  className={`min-w-0 rounded-xl border p-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 sm:p-4 ${active ? "border-primary/50 bg-primary/10 shadow-sm" : "bg-card/40 hover:bg-muted/60"}`}
                >
                  <span className={`mb-3 inline-flex h-8 w-8 items-center justify-center rounded-lg ${active ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary"}`}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className="block truncate text-sm font-semibold">{toolLabel(id)}</span>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">{toolDescription(id)}</span>
                </button>
              );
            })}
          </div>
        </section>

        <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.75fr)] xl:items-start">
          <section className="rounded-2xl border bg-card/60 p-4 shadow-sm sm:p-6" aria-labelledby="ai-workspace-heading">
            <div className="mb-5 flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <selectedTool.icon className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 id="ai-workspace-heading" className="text-lg font-semibold">{toolLabel(tool)}</h2>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">{toolDescription(tool)}</p>
              </div>
            </div>

            <div className="space-y-5">
              <div className="space-y-2">
                <label htmlFor="ai-instruction" className="text-sm font-medium">{t("ai.instructionLabel")}</label>
                <textarea
                  id="ai-instruction"
                  className="min-h-32 w-full resize-y rounded-xl border bg-background px-3.5 py-3 text-sm leading-6 outline-none transition-shadow placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder={t("ai.instructionPlaceholder")}
                  value={instruction}
                  onChange={(event) => setInstruction(event.target.value)}
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="ai-context" className="text-sm font-medium">{t("ai.contextLabel")}</label>
                <textarea
                  id="ai-context"
                  className="min-h-36 w-full resize-y rounded-xl border bg-background px-3.5 py-3 text-sm leading-6 outline-none transition-shadow placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder={t("ai.contextPlaceholder")}
                  value={context}
                  onChange={(event) => setContext(event.target.value)}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label htmlFor="ai-language" className="text-sm font-medium">{t("ai.languageLabel")}</label>
                  <select id="ai-language" className="h-11 w-full rounded-xl border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/50" value={language} onChange={(event) => setLanguage(event.target.value as Locale)}>
                    {Object.entries(languageNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                  </select>
                </div>
                <div className="space-y-2">
                  <label htmlFor="ai-tone" className="text-sm font-medium">{t("ai.toneLabel")}</label>
                  <select id="ai-tone" className="h-11 w-full rounded-xl border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/50" value={tone} onChange={(event) => setTone(event.target.value as Tone)}>
                    {(["professional", "friendly", "concise", "formal"] as Tone[]).map((value) => <option key={value} value={value}>{t(`ai.tones.${value}`)}</option>)}
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs leading-5 text-muted-foreground">{t("ai.privacyHint")}</p>
                <Button className="w-full sm:w-auto" onClick={() => void run()} disabled={!canRun}>
                  {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="me-2 h-4 w-4" aria-hidden="true" />}
                  {busy ? t("ai.generating") : t("ai.run")}
                </Button>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border bg-card/60 p-4 shadow-sm sm:p-6 xl:sticky xl:top-4" aria-labelledby="ai-result-heading">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{t("ai.resultEyebrow")}</p>
                <h2 id="ai-result-heading" className="mt-1 text-lg font-semibold">{t("ai.result")}</h2>
              </div>
              {result && !error && <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />}
            </div>

            <div className="mt-5 min-h-44 rounded-xl border bg-background/60 p-4">
              {busy ? (
                <div className="flex min-h-36 flex-col items-center justify-center text-center">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden="true" />
                  <p className="mt-3 text-sm font-medium">{t("ai.generating")}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{t("ai.generatingDescription")}</p>
                </div>
              ) : error ? (
                <div className="flex min-h-36 flex-col items-center justify-center text-center">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive/10 text-destructive"><X className="h-5 w-5" aria-hidden="true" /></div>
                  <p className="mt-3 text-sm font-semibold">{t("ai.errorTitle")}</p>
                  <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{t("ai.errorDescription")}</p>
                  <Button className="mt-4" variant="outline" size="sm" onClick={() => void regenerate()} disabled={!lastRequest}>
                    <RotateCcw className="me-2 h-4 w-4" aria-hidden="true" />
                    {t("ai.retry")}
                  </Button>
                </div>
              ) : result ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-7">{result}</p>
              ) : (
                <div className="flex min-h-36 flex-col items-center justify-center text-center">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><Sparkles className="h-5 w-5" aria-hidden="true" /></div>
                  <p className="mt-3 text-sm font-medium">{t("ai.emptyResultTitle")}</p>
                  <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{t("ai.emptyResultDescription")}</p>
                </div>
              )}
            </div>

            {result && !error && !busy && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => void copyResult()}>
                  {copied ? <Check className="me-2 h-4 w-4" aria-hidden="true" /> : <Clipboard className="me-2 h-4 w-4" aria-hidden="true" />}
                  {copied ? t("ai.copied") : t("ai.copy")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void regenerate()} disabled={!lastRequest}>
                  <RefreshCw className="me-2 h-4 w-4" aria-hidden="true" />
                  {t("ai.regenerate")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { setResult(""); setError(false); setCopied(false); }}>
                  <X className="me-2 h-4 w-4" aria-hidden="true" />
                  {t("ai.clear")}
                </Button>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
