import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/hooks/use-auth";
import {
  Activity,
  Bell,
  Check,
  ClipboardList,
  FileDown,
  KeyRound,
  LockKeyhole,
  Mail,
  MonitorSmartphone,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Users,
  Webhook,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/hooks/use-i18n";
import {
  accessToken,
  createEnterpriseOrganization,
  createOrganizationApiKey,
  createOrganizationWebhook,
  createSecurityIncident,
  askOrganizationSecurityAssistant,
  getOrganizationSecurityDashboard,
  getOrganizationSecuritySummary,
  listEnterpriseOrganizations,
  listOrganizationApiKeys,
  rotateOrganizationWebhookSecret,
  listOrganizationAuditLogs,
  listOrganizationMembers,
  listOrganizationWebhooks,
  listSecurityIncidents,
  updateOrganizationAiPhishing,
  type EnterpriseOrganization,
  type OrganizationSecuritySummary,
  type SecurityDashboard,
  type SecurityAssistantResponse,
  type SecurityIncident,
} from "@/lib/feature-api";

const ONBOARDING_KEY = "zephyx-enterprise-security-onboarding-dismissed";

function formatDate(value: string, locale?: string) {
  return new Intl.DateTimeFormat(
    locale || (typeof document !== "undefined" ? document.documentElement.lang : undefined) || undefined,
    { dateStyle: "medium", timeStyle: "short" },
  ).format(new Date(value));
}

type OrganizationSnapshot = {
  id: string;
  summary: OrganizationSecuritySummary;
  dashboard: SecurityDashboard;
  incidents: SecurityIncident[];
  members: Array<{ id: string; email: string; name: string; role: string }>;
  auditLogs: Array<{ id: string; action: string; success: boolean; createdAt: string }>;
  apiKeys: Array<{ id: string; name: string; keyPrefix: string; revokedAt: string | null; createdAt: string }>;
  webhooks: Array<{ id: string; url: string; active: boolean; events: string[]; failureCount: number; lastDeliveryAt: string | null; secretNeedsRotation: boolean }>;
};

async function loadOrganizationSnapshot(id: string): Promise<OrganizationSnapshot> {
  const [summary, dashboard, incidents, members, logs, keys, webhooks] = await Promise.all([
    getOrganizationSecuritySummary(id),
    getOrganizationSecurityDashboard(id),
    listSecurityIncidents(id),
    listOrganizationMembers(id),
    listOrganizationAuditLogs(id),
    listOrganizationApiKeys(id),
    listOrganizationWebhooks(id),
  ]);
  return { id, summary, dashboard, incidents: incidents.incidents, members: members.members,
    auditLogs: logs.logs, apiKeys: keys.apiKeys, webhooks: webhooks.webhooks };
}

export default function EnterpriseSecurity() {
  const { user } = useAuth();
  return <EnterpriseSecurityContent key={user?.id ?? ""} />;
}

function EnterpriseSecurityContent() {
  const { locale, t } = useI18n();
  const isRtl = locale === "ar" || locale === "ur";
  const [organizations, setOrganizations] = useState<EnterpriseOrganization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [snapshot, setSnapshot] = useState<OrganizationSnapshot | null>(null);
  const currentSnapshot = snapshot?.id === organizationId ? snapshot : null;
  const summary = currentSnapshot?.summary ?? null;
  const securityDashboard = currentSnapshot?.dashboard ?? null;
  const incidents = currentSnapshot?.incidents ?? [];
  const members = currentSnapshot?.members ?? [];
  const auditLogs = currentSnapshot?.auditLogs ?? [];
  const apiKeys = currentSnapshot?.apiKeys ?? [];
  const webhooks = currentSnapshot?.webhooks ?? [];
  const [assistantResponse, setAssistantResponse] = useState<SecurityAssistantResponse | null>(null);
  const activeOrganization = useRef("");
  const requestSequence = useRef(0);
  const [newOrg, setNewOrg] = useState("");
  const [incidentTitle, setIncidentTitle] = useState("");
  const [incidentDescription, setIncidentDescription] = useState("");
  const [apiKeyName, setApiKeyName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [oneTimeSecret, setOneTimeSecret] = useState("");
  const [dismissed, setDismissed] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(ONBOARDING_KEY) === "1");
  const [error, setError] = useState("");
  const [aiPhishingBusy, setAiPhishingBusy] = useState(false);
  const [assistantQuestion, setAssistantQuestion] = useState("");
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [downloading, setDownloading] = useState<"csv" | "pdf" | null>(null);

  const selected = useMemo(() => organizations.find((organization) => organization.id === organizationId) ?? null, [organizations, organizationId]);
  const canManage = selected?.role === "owner" || selected?.role === "admin";

  const stateCopy = {
    safe: { label: t("email.securityStateSafe"), description: t("enterprise.riskSafeDescription"), icon: ShieldCheck, className: "text-emerald-700 bg-emerald-50/80 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-900" },
    suspicious: { label: t("email.securityStateSuspicious"), description: t("enterprise.riskSuspiciousDescription"), icon: ShieldAlert, className: "text-amber-800 bg-amber-50/80 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-900" },
    dangerous: { label: t("email.securityStateDangerous"), description: t("enterprise.riskDangerousDescription"), icon: ShieldAlert, className: "text-red-800 bg-red-50/80 border-red-200 dark:bg-red-950/30 dark:text-red-300 dark:border-red-900" },
    blocked: { label: t("email.securityStateBlocked"), description: t("enterprise.riskBlockedDescription"), icon: X, className: "text-slate-800 bg-slate-100/80 border-slate-300 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700" },
  } as const;

  function chooseOrganization(id: string) {
    if (id === organizationId) return;
    activeOrganization.current = id;
    ++requestSequence.current;
    setOrganizationId(id);
    setSnapshot(null);
    setOneTimeSecret("");
    setAssistantResponse(null);
    setAssistantQuestion("");
    setIncidentTitle("");
    setIncidentDescription("");
    setApiKeyName("");
    setWebhookUrl("");
    setError("");
  }

  async function refreshOrganization(id: string) {
    if (!id || activeOrganization.current !== id) return;
    const request = ++requestSequence.current;
    const next = await loadOrganizationSnapshot(id);
    if (activeOrganization.current === id && requestSequence.current === request) setSnapshot(next);
  }

  useEffect(() => {
    let active = true;
    void listEnterpriseOrganizations().then(({ organizations: result }) => {
      if (!active) return;
      setOrganizations(result);
      setOrganizationId(current => current || result[0]?.id || "");
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "Unable to load organizations");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    activeOrganization.current = organizationId;
    const request = ++requestSequence.current;
    if (!organizationId) return;
    let active = true;
    void loadOrganizationSnapshot(organizationId).then(next => {
      if (active && activeOrganization.current === organizationId && requestSequence.current === request) setSnapshot(next);
    }).catch(cause => {
      if (active && activeOrganization.current === organizationId && requestSequence.current === request) {
        setError(cause instanceof Error ? cause.message : "Unable to load security data");
      }
    });
    return () => {
      active = false;
      if (activeOrganization.current === organizationId) activeOrganization.current = "";
    };
  }, [organizationId]);

  async function run(action: () => Promise<void>) {
    setError("");
    const scope = activeOrganization.current;
    try { await action(); } catch (cause) {
      if (scope === activeOrganization.current) setError(cause instanceof Error ? cause.message : "Request failed");
    }
  }
  async function createOrg() { await run(async () => { const created = await createEnterpriseOrganization(newOrg); setNewOrg(""); setOrganizations((current) => [...current, created]); chooseOrganization(created.id); }); }
  async function createIncident() { if (!organizationId || !incidentTitle.trim()) return; await run(async () => { await createSecurityIncident(organizationId, { title: incidentTitle, description: incidentDescription, severity: "medium" }); if (activeOrganization.current === organizationId) { setIncidentTitle(""); setIncidentDescription(""); } await refreshOrganization(organizationId); }); }
  async function createKey() { if (!organizationId || !apiKeyName.trim()) return; await run(async () => { const created = await createOrganizationApiKey(organizationId, apiKeyName); if (activeOrganization.current === organizationId) { setApiKeyName(""); setOneTimeSecret(created.secret); } await refreshOrganization(organizationId); }); }
  async function createHook() { if (!organizationId || !webhookUrl.trim()) return; await run(async () => { const created = await createOrganizationWebhook(organizationId, { url: webhookUrl, events: ["incident.created", "incident.updated", "api_key.created"] }); if (activeOrganization.current === organizationId) { setWebhookUrl(""); setOneTimeSecret(created.secret); } await refreshOrganization(organizationId); }); }
  async function rotateHook(webhookId: string) { if (!organizationId || !canManage) return; await run(async () => { const created = await rotateOrganizationWebhookSecret(organizationId, webhookId); if (activeOrganization.current === organizationId) setOneTimeSecret(created.secret); await refreshOrganization(organizationId); }); }
  async function toggleAiPhishing() { if (!organizationId || !summary || !canManage) return; setAiPhishingBusy(true); await run(async () => { await updateOrganizationAiPhishing(organizationId, !summary.aiPhishing.enabled); await refreshOrganization(organizationId); }); setAiPhishingBusy(false); }
  async function askAssistant() { if (!organizationId || !assistantQuestion.trim()) return; setAssistantBusy(true); await run(async () => { const response = await askOrganizationSecurityAssistant(organizationId, assistantQuestion.trim(), locale); if (activeOrganization.current === organizationId) { setAssistantResponse(response); setAssistantQuestion(""); } }); setAssistantBusy(false); }
  async function download(extension: "csv" | "pdf") {
    if (!organizationId || downloading) return;
    setDownloading(extension); setError("");
    try {
      const headers = new Headers();
      const token = accessToken();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const response = await fetch(`/api/enterprise/${encodeURIComponent(organizationId)}/reports.${extension}`, { headers });
      if (!response.ok) { const body = await response.json().catch(() => null); throw new Error(body?.error ?? `Download failed (${response.status})`); }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a"); link.href = url; link.download = `zephyx-security-${organizationId}.${extension}`; document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Download failed"); } finally { setDownloading(null); }
  }

  const safe = summary?.riskSummary.safe ?? 0;
  const suspicious = summary?.riskSummary.suspicious ?? 0;
  const dangerous = summary?.riskSummary.dangerous ?? 0;
  const blocked = summary?.riskSummary.blocked ?? 0;
  const totalRisk = safe + suspicious + dangerous + blocked;
  const securityState = (dangerous > 0 || summary?.criticalIncidents) ? "dangerous" : (suspicious > 0 || summary?.openIncidents) ? "suspicious" : "safe";
  const StateIcon = stateCopy[securityState].icon;
  const latestUpdate = securityDashboard?.generatedAt ?? new Date().toISOString();

  function dismissOnboarding() { setDismissed(true); window.localStorage.setItem(ONBOARDING_KEY, "1"); }

  const dashboardData = securityDashboard as (SecurityDashboard & {
    accountSecurity?: {
      twoFactorEnabled?: number; twoFactorDisabled?: number; twoFactorAdoptionPercent?: number;
      activeSessions?: number; recentLogins?: number; trustedDevices?: number; suspiciousAttempts?: number; newDeviceAlerts?: number;
      sessionDetails?: Array<{ id?: string; name?: string; email?: string; deviceName?: string; userAgent?: string; location?: string; status?: string; lastUsedAt?: string; createdAt?: string }>;
    };
    passwordSecurity?: { policyStatus?: string; strengthPercent?: number; strengthStatus?: string; expirationDays?: number; recoveryConfigured?: boolean; lockedAccounts?: number };
    emailSecurity?: { spfStatus?: string; dkimStatus?: string; dmarcStatus?: string; antiSpamStatus?: string; antiPhishingStatus?: string; malwareStatus?: string; attachmentStatus?: string; contentFilteringStatus?: string };
  }) | null;
  const accountSecurity = dashboardData?.accountSecurity;
  const passwordSecurity = dashboardData?.passwordSecurity;
  const emailSecurity = dashboardData?.emailSecurity;
  const copy = (en: string, ar: string) => locale === "ar" ? ar : en;

  return (
    <main id="overview" className="min-h-screen bg-[#f6f8fb] text-slate-950 dark:bg-slate-950 dark:text-slate-50" dir={isRtl ? "rtl" : "ltr"}>
      <div className="flex min-h-screen">
        <aside className="hidden w-[248px] shrink-0 border-e border-slate-800/80 bg-[#111827] text-slate-200 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
          <div className="flex h-[72px] items-center gap-3 border-b border-white/10 px-5"><div className="grid h-10 w-10 place-items-center rounded-xl bg-blue-600"><ShieldCheck className="h-5 w-5 text-white" /></div><div><p className="font-bold text-white">Zephyx Mail</p><p className="text-[11px] text-slate-400">Enterprise Security</p></div></div>
          <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-5 text-[13px]">
            <NavLink href="#overview" label={copy("Overview","نظرة عامة")} icon={<ShieldCheck />} active />
            <NavLink href="#authentication" label={copy("Authentication","المصادقة")} icon={<LockKeyhole />} />
            <NavLink href="#login-devices" label={copy("Login & Devices","تسجيل الدخول والأجهزة")} icon={<MonitorSmartphone />} />
            <NavLink href="#password-account" label={copy("Password & Account","كلمة المرور والحساب")} icon={<KeyRound />} />
            <NavLink href="#email-security" label={copy("Email Security","أمان البريد الإلكتروني")} icon={<Mail />} />
            <NavLink href="#security-alerts" label={copy("Security Alerts","تنبيهات الأمان")} icon={<Bell />} badge={summary?.openIncidents || undefined} />
            <NavLink href="#audit-log" label={copy("Audit Log","سجل التدقيق")} icon={<ClipboardList />} />
            <div className="my-5 border-t border-white/10" />
            <NavLink href="#security-policies" label={copy("Security Policies","سياسات الأمان")} icon={<LockKeyhole />} />
          </nav>
          <div className="border-t border-white/10 p-3"><div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4"><p className="text-xs font-semibold text-white">{stateCopy[securityState].label}</p><p className="mt-1 truncate text-[10px] text-slate-400">{selected?.name ?? t("enterprise.selectOrg")}</p></div></div>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
            <div className="flex h-16 items-center gap-2 px-3 sm:px-5 lg:px-7">
              <details className="relative lg:hidden"><summary className="grid h-10 w-10 cursor-pointer list-none place-items-center rounded-xl border bg-white shadow-sm dark:bg-slate-900 [&::-webkit-details-marker]:hidden"><MenuIcon /></summary><div className="fixed inset-0 top-16 z-50 bg-slate-950/40"><div className="h-[calc(100vh-4rem)] w-[min(86vw,320px)] overflow-y-auto bg-[#111827] p-4 text-slate-200 shadow-2xl"><div className="mb-5 flex items-center gap-3"><div className="grid h-9 w-9 place-items-center rounded-xl bg-blue-600"><ShieldCheck className="h-5 w-5 text-white" /></div><div><p className="font-bold text-white">Zephyx Mail</p><p className="text-[10px] text-slate-400">Enterprise Security</p></div></div><div className="space-y-1"><DrawerLink href="#overview" label={copy("Overview","نظرة عامة")} icon={<ShieldCheck />} /><DrawerLink href="#authentication" label={copy("Authentication","المصادقة")} icon={<LockKeyhole />} /><DrawerLink href="#login-devices" label={copy("Login & Devices","تسجيل الدخول والأجهزة")} icon={<MonitorSmartphone />} /><DrawerLink href="#password-account" label={copy("Password & Account","كلمة المرور والحساب")} icon={<KeyRound />} /><DrawerLink href="#email-security" label={copy("Email Security","أمان البريد الإلكتروني")} icon={<Mail />} /><DrawerLink href="#security-alerts" label={copy("Security Alerts","تنبيهات الأمان")} icon={<Bell />} badge={summary?.openIncidents || undefined} /><DrawerLink href="#audit-log" label={copy("Audit Log","سجل التدقيق")} icon={<ClipboardList />} /><DrawerLink href="#security-policies" label={copy("Security Policies","سياسات الأمان")} icon={<LockKeyhole />} /><div className="my-4 border-t border-white/10" /><DrawerLink href="#administration" label={copy("Administration","الإدارة")} icon={<LockKeyhole />} /></div></div></div></details>
              <div className="relative min-w-0 max-w-[640px] flex-1"><Input aria-label={copy("Search security events","البحث في أحداث الأمان")} placeholder={copy("Search users, devices, security events...","ابحث عن المستخدمين والأجهزة وأحداث الأمان...")} className="h-10 rounded-xl border-0 bg-slate-100 pe-14 text-sm shadow-none dark:bg-slate-900" /><span className="pointer-events-none absolute end-2 top-1/2 hidden -translate-y-1/2 rounded-md border bg-white px-1.5 py-0.5 text-[10px] text-slate-500 sm:block dark:border-slate-700 dark:bg-slate-950">Ctrl K</span></div>
              <div className="ms-auto flex shrink-0 items-center gap-1 sm:gap-2"><Button variant="ghost" size="icon" className="hidden sm:inline-flex"><Bell className="h-4 w-4" /></Button><span className="hidden text-xs font-medium text-slate-500 sm:inline">{locale === "ar" ? "AR" : "EN"}</span><div className="grid h-9 w-9 place-items-center rounded-full bg-slate-900 text-xs font-bold text-white dark:bg-white dark:text-slate-900">S</div><div className="hidden sm:block"><p className="text-xs font-semibold">Shehab Alsharaby</p><p className="text-[10px] text-muted-foreground">Organization Admin</p></div></div>
            </div>
          </header>

          <div className="mx-auto w-full max-w-[1540px] px-3 pb-24 pt-4 sm:px-5 sm:py-6 lg:px-7 xl:px-8">
            <header className="mb-5 flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between"><div><div className="flex flex-wrap items-baseline gap-x-3"><h1 className="text-[25px] font-bold tracking-tight sm:text-[30px] lg:text-[32px]">{t("enterprise.title")}</h1><span className="text-lg font-semibold text-slate-700 dark:text-slate-300">مركز أمان المؤسسة</span></div><p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t("enterprise.headerDescription")}</p><div className="mt-3 flex flex-wrap gap-4 text-[11px] text-muted-foreground"><span>{formatDate(latestUpdate, locale)}</span><span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />{copy("All systems operational","جميع الأنظمة تعمل بشكل طبيعي")}</span></div></div><div className="flex flex-wrap gap-2"><Button variant="outline" className="h-9 rounded-lg bg-white text-xs dark:bg-slate-900" onClick={() => void download("csv")} disabled={!organizationId || downloading !== null}><FileDown className="me-2 h-4 w-4" />{t("enterprise.downloadCsv")}</Button><Button className="h-9 rounded-lg bg-blue-600 text-xs hover:bg-blue-700" onClick={() => void download("pdf")} disabled={!organizationId || downloading !== null}><FileDown className="me-2 h-4 w-4" />{copy("Generate Report","إنشاء التقرير")}</Button></div></header>

            {!dismissed && <section className="mb-5 rounded-2xl border border-blue-100 bg-blue-50/70 p-4 shadow-sm dark:border-blue-900 dark:bg-blue-950/20"><div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">{t("enterprise.onboardingTitle")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("enterprise.onboardingDescription")}</p></div><Button variant="ghost" onClick={dismissOnboarding}>×</Button></div><div className="mt-4 grid gap-2 sm:grid-cols-3"><Step text={t("enterprise.onboardingStep1")} /><Step text={t("enterprise.onboardingStep2")} /><Step text={t("enterprise.onboardingStep3")} /></div></section>}

            <section className="mb-5 rounded-2xl border bg-white p-3 shadow-sm dark:bg-slate-900 sm:p-4"><div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"><div className="flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/30"><Users className="h-5 w-5" /></div><div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{t("enterprise.organization")}</p><p className="truncate text-base font-semibold sm:text-lg">{selected?.name ?? t("enterprise.selectOrg")}</p><p className="text-[11px] text-muted-foreground">{copy("Enterprise Plan","الخطة المؤسسية")}</p></div></div><div className="flex w-full flex-col gap-2 sm:flex-row lg:w-auto lg:min-w-[520px]"><select value={organizationId} onChange={(event) => chooseOrganization(event.target.value)} className="h-10 w-full rounded-xl border bg-background px-3 text-sm"><option value="">{t("enterprise.selectOrg")}</option>{organizations.map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}</select>{(organizations.length === 0 || canManage) && <div className="flex gap-2"><Input value={newOrg} onChange={(event) => setNewOrg(event.target.value)} placeholder={t("enterprise.newOrgNamePlaceholder")} /><Button onClick={() => void createOrg()} disabled={!newOrg.trim()}><Plus className="h-4 w-4" /></Button></div>}</div></div></section>
            {error && <div role="alert" className="mb-5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30">{error}</div>}

            {summary && <>
              <section className="overflow-hidden rounded-2xl border bg-white shadow-sm dark:bg-slate-900"><div className="grid lg:grid-cols-[1.2fr_1fr]"><div className="flex items-center gap-4 p-5 sm:p-6"><div className={`grid h-16 w-16 shrink-0 place-items-center rounded-2xl ${securityState === "safe" ? "bg-emerald-100" : securityState === "suspicious" ? "bg-amber-100" : "bg-red-100"}`}><StateIcon className={`h-9 w-9 ${securityState === "safe" ? "text-emerald-600" : securityState === "suspicious" ? "text-amber-600" : "text-red-600"}`} /></div><div><p className="text-xs font-semibold text-slate-500">{t("enterprise.securityStatus")}</p><h2 className="mt-1 text-2xl font-bold text-emerald-600">{stateCopy[securityState].label}</h2><p className="mt-1 text-sm text-muted-foreground">{stateCopy[securityState].description}</p><p className="mt-2 text-[11px] text-muted-foreground">{t("enterprise.lastUpdated")}: {formatDate(latestUpdate, locale)}</p></div></div><div className="flex items-center border-t bg-slate-50/70 p-5 lg:border-s lg:border-t-0 dark:bg-slate-950/30"><div><p className="font-semibold text-emerald-700">{copy("Your organization is protected","مؤسستك محمية")}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{copy("Your email, accounts, and data are secure. Continue to monitor for new alerts.","بريدك وحساباتك وبياناتك محمية. استمر في مراقبة التنبيهات.")}</p></div></div></div></section>
              <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><SummaryCard icon={<Users />} label={t("enterprise.members")} value={summary.members} detail={copy("Active organization members","أعضاء المؤسسة النشطون")} /><SummaryCard icon={<MonitorSmartphone />} label={copy("Active sessions","الجلسات النشطة")} value={accountSecurity?.activeSessions ?? "—"} detail={copy("Currently signed in","المستخدمون المسجلون حاليًا")} /><SummaryCard icon={<Bell />} label={t("enterprise.alerts")} value={summary.openIncidents} detail={`${summary.criticalIncidents} ${t("enterprise.criticalIncidents")}`} tone="red" /><SummaryCard icon={<Activity />} label={t("enterprise.averageRiskScore")} value={totalRisk ? `${Math.round(((suspicious + dangerous + blocked) / totalRisk) * 100)}/100` : "—"} detail={copy("Risk signals","مؤشرات المخاطر")} /></section>

              <section id="security-overview" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={copy("Security Overview","نظرة عامة على الأمان")} description={t("enterprise.securitySettingsDescription")} icon={<ShieldCheck />} /><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4"><OverviewCard icon={<LockKeyhole />} title={t("enterprise.twoFactor")} value={accountSecurity?.twoFactorAdoptionPercent !== undefined ? `${accountSecurity.twoFactorAdoptionPercent}%` : "—"} status={accountSecurity ? `${accountSecurity.twoFactorEnabled ?? 0} ${copy("protected","محمي")} · ${accountSecurity.twoFactorDisabled ?? 0} ${copy("not enabled","غير مفعّل")}` : t("enterprise.notConfigured")} tone="blue" progress={accountSecurity?.twoFactorAdoptionPercent} /><OverviewCard icon={<KeyRound />} title={copy("Password security","أمان كلمة المرور")} value={passwordSecurity?.strengthPercent !== undefined ? `${passwordSecurity.strengthPercent}%` : passwordSecurity?.strengthStatus ?? "—"} status={passwordSecurity?.policyStatus ?? t("enterprise.notConfigured")} tone="violet" progress={passwordSecurity?.strengthPercent} /><OverviewCard icon={<Mail />} title="SPF" value={emailSecurity?.spfStatus ?? "—"} status={emailSecurity?.spfStatus ? copy("Domain protected","النطاق محمي") : t("enterprise.notConfigured")} tone="green" /><OverviewCard icon={<ShieldCheck />} title={t("enterprise.mailSecurity")} value={emailSecurity?.antiSpamStatus ?? "—"} status={emailSecurity?.antiPhishingStatus ? copy("All protections on","جميع وسائل الحماية مفعلة") : t("enterprise.notConfigured")} tone="blue" /></div></section>

              <section id="authentication" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={copy("Authentication","المصادقة")} description={copy("Manage how users sign in to your organization.","إدارة كيفية تسجيل دخول المستخدمين إلى مؤسستك.")} icon={<LockKeyhole />} /><div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4"><SettingRow icon={<LockKeyhole />} title={t("enterprise.twoFactor")} value={accountSecurity?.twoFactorAdoptionPercent !== undefined ? `${accountSecurity.twoFactorAdoptionPercent}%` : t("enterprise.notConfigured")} /><SettingRow icon={<ShieldCheck />} title={copy("Authentication methods","طرق المصادقة")} value={accountSecurity ? t("enterprise.active") : t("enterprise.notConfigured")} /><SettingRow icon={<KeyRound />} title={copy("Recovery options","خيارات الاسترداد")} value={accountSecurity ? t("enterprise.active") : t("enterprise.notConfigured")} /><SettingRow icon={<ShieldCheck />} title={copy("Login security","أمان تسجيل الدخول")} value={stateCopy[securityState].label} /></div></section>

              <section id="login-devices" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={copy("Login & Devices","تسجيل الدخول والأجهزة")} description={copy("Monitor user sessions and device activity.","مراقبة الجلسات ونشاط الأجهزة.")} icon={<MonitorSmartphone />} /><div className="grid gap-3 sm:grid-cols-3"><Metric label={copy("Active sessions","الجلسات النشطة")} value={accountSecurity?.activeSessions ?? "—"} /><Metric label={copy("Trusted devices","الأجهزة الموثوقة")} value={accountSecurity?.trustedDevices ?? "—"} /><Metric label={copy("Suspicious attempts","المحاولات المشبوهة")} value={accountSecurity?.suspiciousAttempts ?? "—"} /></div><div className="mt-4 grid gap-2 lg:grid-cols-2">{accountSecurity?.sessionDetails?.length ? accountSecurity.sessionDetails.slice(0,8).map((session,index)=><SessionRow key={session.id ?? `${session.email}-${index}`} session={session} locale={locale} copy={copy} />) : <Empty text={copy("Session details are not exposed by the current security payload.","تفاصيل الجلسات غير متاحة في حمولة الأمان الحالية.")} />}</div><div className="mt-3 grid gap-3 sm:grid-cols-2"><Metric label={copy("Recent login activity","نشاط تسجيل الدخول الأخير")} value={accountSecurity?.recentLogins ?? "—"} /><Metric label={copy("New device alerts","تنبيهات الأجهزة الجديدة")} value={accountSecurity?.newDeviceAlerts ?? "—"} /></div></section>

              <section id="password-account" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={copy("Password & Account Security","أمان كلمة المرور والحسابات")} description={copy("Manage password policies and account protection settings.","إدارة سياسات كلمات المرور وإعدادات حماية الحسابات.")} icon={<KeyRound />} /><div className="grid gap-2"><SecurityDetailRow icon={<KeyRound />} title={t("enterprise.passwordPolicy")} detail={copy("Enforce strong password requirements.","فرض متطلبات قوية لكلمات المرور.")} value={passwordSecurity?.policyStatus ?? t("enterprise.notConfigured")} /><SecurityDetailRow icon={<Activity />} title={copy("Password strength","قوة كلمة المرور")} detail={copy("Average strength across the organization.","متوسط قوة كلمات المرور في المؤسسة.")} value={passwordSecurity?.strengthPercent !== undefined ? `${passwordSecurity.strengthPercent}%` : passwordSecurity?.strengthStatus ?? "—"} /><SecurityDetailRow icon={<LockKeyhole />} title={copy("Password expiration","انتهاء صلاحية كلمة المرور")} detail={copy("Password expiration status.","حالة انتهاء صلاحية كلمة المرور.")} value={passwordSecurity?.expirationDays ? `${passwordSecurity.expirationDays} ${copy("days","يوم")}` : t("enterprise.notConfigured")} /><SecurityDetailRow icon={<ShieldCheck />} title={copy("Account recovery","استرداد الحساب")} detail={copy("Recovery options configured.","خيارات استرداد الحساب مُهيأة.")} value={passwordSecurity?.recoveryConfigured === undefined ? t("enterprise.notConfigured") : passwordSecurity.recoveryConfigured ? t("enterprise.active") : t("enterprise.inactive")} /><SecurityDetailRow icon={<Users />} title={copy("Locked accounts","الحسابات المقفلة")} detail={copy("Accounts locked due to security reasons.","الحسابات المقفلة لأسباب أمنية.")} value={passwordSecurity?.lockedAccounts ?? "—"} danger={(passwordSecurity?.lockedAccounts ?? 0) > 0} /></div></section>

              <section id="email-security" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={t("enterprise.mailSecurity")} description={copy("Protect your organization's email from threats.","حماية بريد مؤسستك من التهديدات.")} icon={<Mail />} /><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><EmailTile title="SPF" status={emailSecurity?.spfStatus ?? "—"} detail={copy("Domain protected","النطاق محمي")} icon={<Mail />} /><EmailTile title="DKIM" status={emailSecurity?.dkimStatus ?? "—"} detail={copy("Messages are signed","الرسائل موقعة")} icon={<ShieldCheck />} /><EmailTile title="DMARC" status={emailSecurity?.dmarcStatus ?? "—"} detail={copy("Policy protection","حماية السياسة")} icon={<ShieldCheck />} /><EmailTile title={copy("Anti-spam","مكافحة الرسائل المزعجة")} status={emailSecurity?.antiSpamStatus ?? "—"} detail={copy("Blocking unwanted email","حظر البريد غير المرغوب")} icon={<ShieldCheck />} /><EmailTile title={copy("Anti-phishing","مكافحة التصيد")} status={emailSecurity?.antiPhishingStatus ?? "—"} detail={copy("Detecting phishing attempts","اكتشاف محاولات التصيد")} icon={<ShieldAlert />} /><EmailTile title={copy("Malware protection","الحماية من البرمجيات الخبيثة")} status={emailSecurity?.malwareStatus ?? "—"} detail={copy("Scanning attachments","فحص المرفقات")} icon={<ShieldCheck />} /><EmailTile title={copy("Attachment protection","حماية المرفقات")} status={emailSecurity?.attachmentStatus ?? "—"} detail={copy("Blocking risky file types","حظر أنواع الملفات الخطرة")} icon={<Webhook />} /><EmailTile title={copy("Content filtering","تصفية المحتوى")} status={emailSecurity?.contentFilteringStatus ?? "—"} detail={copy("Filtering harmful content","تصفية المحتوى الضار")} icon={<LockKeyhole />} /></div></section>

              <section id="security-alerts" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={t("enterprise.alertsAndIncidents")} description={copy("Recent security events and alerts.","أحدث أحداث وتنبيهات الأمان.")} icon={<Bell />} /><div className="mb-4 flex flex-wrap gap-2"><AlertFilter label={copy("All","الكل")} active /><AlertFilter label={copy("Critical","حرج")} tone="critical" /><AlertFilter label={copy("Warning","تحذير")} tone="warning" /><AlertFilter label={copy("Info","معلومة")} tone="info" /><AlertFilter label={copy("Resolved","تم الحل")} tone="resolved" /></div><div className="space-y-2.5">{incidents.length ? incidents.slice(0,8).map((incident)=><AlertRow key={incident.id} incident={incident} locale={locale} copy={copy} />) : <Empty text={t("enterprise.noIncidents")} />}</div>{canManage && <div className="mt-4 grid gap-2 border-t pt-4 sm:grid-cols-[1fr_1fr_auto]"><Input placeholder={t("enterprise.incidentTitlePlaceholder")} value={incidentTitle} onChange={(event)=>setIncidentTitle(event.target.value)} /><Input placeholder={t("enterprise.incidentDescriptionPlaceholder")} value={incidentDescription} onChange={(event)=>setIncidentDescription(event.target.value)} /><Button onClick={()=>void createIncident()} disabled={!incidentTitle.trim()}>{t("enterprise.registerIncident")}</Button></div>}</section>

              <section id="audit-log" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6"><SectionHeading title={t("enterprise.auditLogTitle")} description={copy("Track all security-related actions in your organization.","تتبع جميع الإجراءات المتعلقة بالأمان في مؤسستك.")} icon={<ClipboardList />} /><div className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto]"><Input placeholder={copy("Search audit logs...","ابحث في سجل التدقيق...")} /><Button variant="outline" size="sm">{copy("All actions","كل الإجراءات")}</Button><Button variant="outline" size="sm">{copy("All users","كل المستخدمين")}</Button><Button variant="outline" size="sm">{copy("Last 7 days","آخر 7 أيام")}</Button><Button variant="outline" size="sm" onClick={()=>void download("csv")} disabled={!organizationId || downloading!==null}><FileDown className="me-1 h-4 w-4" />{t("enterprise.downloadCsv")}</Button></div><div className="overflow-x-auto rounded-xl border"><div className="min-w-[760px]"><div className="grid grid-cols-[1.15fr_1.1fr_1.2fr_1.1fr_1.2fr_.8fr] gap-2 bg-slate-50 px-3 py-2.5 text-[10px] font-semibold text-muted-foreground dark:bg-slate-950"><span>{copy("Date & Time","التاريخ والوقت")}</span><span>{copy("User","المستخدم")}</span><span>{copy("Action","الإجراء")}</span><span>{copy("Resource","المورد")}</span><span>{copy("IP / Device","IP / الجهاز")}</span><span>{copy("Status","الحالة")}</span></div>{auditLogs.slice(0,10).map(log=><AuditRow key={log.id} log={log} locale={locale} copy={copy} />)}{auditLogs.length===0 && <div className="p-4"><Empty text={t("enterprise.noActivity")} /></div>}</div></div></section>

              <section id="security-policies" className="mt-5 scroll-mt-20 rounded-2xl border bg-white p-5 shadow-sm dark:bg-slate-900 sm:p-6">
                <SectionHeading title={copy("Security Policies","سياسات الأمان")} description={copy("Review the organization security controls currently available from the security dashboard.","مراجعة ضوابط أمان المؤسسة المتاحة حاليًا من لوحة الأمان.")} icon={<LockKeyhole />} />
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <PolicyTile title={copy("Password Policy","سياسة كلمة المرور")} value={passwordSecurity?.policyStatus || copy("Not configured","غير مهيأة")} detail={copy("Current organization password policy status","حالة سياسة كلمة المرور الحالية للمؤسسة")} />
                  <PolicyTile title={copy("2FA Policy","سياسة المصادقة الثنائية")} value={accountSecurity?.twoFactorAdoptionPercent != null ? `${accountSecurity.twoFactorAdoptionPercent}%` : copy("Not configured","غير مهيأة")} detail={copy("Current two-factor adoption data","بيانات اعتماد المصادقة الثنائية الحالية")} />
                  <PolicyTile title={copy("Email Authentication","مصادقة البريد الإلكتروني")} value={emailSecurity?.dmarcStatus || copy("Not configured","غير مهيأة")} detail={copy("DMARC status from the security dashboard","حالة DMARC من لوحة الأمان")} />
                  <PolicyTile title={copy("AI Phishing Protection","حماية التصيد بالذكاء الاصطناعي")} value={summary.aiPhishing.enabled ? copy("Enabled","مفعّلة") : copy("Not configured","غير مهيأة")} detail={copy("Organization consent and provider state","موافقة المؤسسة وحالة المزود")} />
                </div>
              </section>

              <section id="administration" className="mt-5 grid gap-5 scroll-mt-20 lg:grid-cols-3"><Panel title={t("enterprise.membersAndPermissions")} icon={<Users />}><div className="space-y-2">{members.map(member=><div key={member.id} className="flex items-center justify-between gap-3 rounded-xl border p-3 text-sm"><span className="min-w-0"><bdi dir="auto" className="truncate">{member.name}</bdi><span className="ms-2 text-muted-foreground"><bdi dir="ltr">{member.email}</bdi></span></span><span className="rounded-full bg-muted px-2 py-1 text-xs">{member.role}</span></div>)}{members.length===0 && <Empty text={t("enterprise.addMembersAfterCreate")} />}</div></Panel><Panel title={t("enterprise.apiKeysTitle")} icon={<KeyRound />}><div className="space-y-2">{apiKeys.map(key=><div key={key.id} className="flex items-center justify-between gap-3 rounded-xl border p-3 text-sm"><span className="truncate">{key.name} <span className="font-mono text-xs text-muted-foreground">{key.keyPrefix}…</span></span><span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700">{key.revokedAt?t("enterprise.revoked"):t("enterprise.active")}</span></div>)}{canManage&&<div className="flex gap-2 border-t pt-3"><Input placeholder={t("enterprise.keyNamePlaceholder")} value={apiKeyName} onChange={e=>setApiKeyName(e.target.value)} /><Button size="sm" onClick={()=>void createKey()} disabled={!apiKeyName.trim()}><Plus className="h-4 w-4" /></Button></div>}</div></Panel><Panel title={t("enterprise.webhooksTitle")} icon={<Webhook />}><div className="space-y-2">{webhooks.map(hook=><div key={hook.id} className="rounded-xl border p-3 text-sm"><div className="flex items-center justify-between gap-3"><bdi dir="ltr" className="truncate">{hook.url}</bdi><span className="text-[10px] text-emerald-600">{hook.active?t("enterprise.active"):t("enterprise.inactive")}</span></div><div className="mt-2 text-xs text-muted-foreground">{t("enterprise.webhookFailures")}: {hook.failureCount}</div>{canManage&&hook.secretNeedsRotation&&<Button size="sm" variant="ghost" className="mt-2" onClick={()=>void rotateHook(hook.id)}>{t("enterprise.rotateSecret")}</Button>}</div>)}{canManage&&<div className="flex gap-2 border-t pt-3"><Input placeholder="https://example.com/webhook" value={webhookUrl} onChange={e=>setWebhookUrl(e.target.value)} /><Button size="sm" onClick={()=>void createHook()} disabled={!webhookUrl.trim()}><Plus className="h-4 w-4" /></Button></div>}</div></Panel></section>

              <section className="mt-5 grid gap-5 lg:grid-cols-2"><Panel title={t("enterprise.aiPhishingTitle")} icon={<Activity />}><p className="text-sm text-muted-foreground">{t("enterprise.aiPhishingDescription")}</p><div className="mt-4 grid grid-cols-3 gap-2"><Metric label={t("enterprise.analyzedMessages")} value={summary.analyzedMessages} /><Metric label={t("enterprise.phishingAttempts")} value={securityDashboard?.phishingAttempts??0} /><Metric label={t("enterprise.criticalIncidents")} value={summary.criticalIncidents} /></div>{canManage&&<Button className="mt-4 w-full" variant="outline" disabled={aiPhishingBusy} onClick={()=>void toggleAiPhishing()}>{aiPhishingBusy?t("enterprise.saving"):summary.aiPhishing.enabled?t("enterprise.disableAnalysis"):t("enterprise.enableWithConsent")}</Button>}</Panel><Panel title={t("enterprise.assistantTitle")} icon={<ShieldCheck />}><p className="mb-3 text-sm text-muted-foreground">{t("enterprise.assistantDescription")}</p><form className="flex flex-col gap-2 sm:flex-row" onSubmit={e=>{e.preventDefault();void askAssistant();}}><Input value={assistantQuestion} onChange={e=>setAssistantQuestion(e.target.value)} placeholder={t("enterprise.assistantPlaceholder")} /><Button type="submit" disabled={assistantBusy||!assistantQuestion.trim()}>{assistantBusy?"…":t("enterprise.assistantAsk")}</Button></form>{assistantResponse?.answer&&<div className="mt-3 rounded-xl bg-blue-50 p-3 text-sm"><p className="font-medium">{t("enterprise.assistantAnswer")}</p><p className="mt-1">{assistantResponse.answer}</p></div>}</Panel></section>
            </>}
            {oneTimeSecret&&<section className="mt-5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm"><b>{t("enterprise.saveSecretNow")}</b> {t("enterprise.secretShownOnce")} <code className="ms-2 break-all">{oneTimeSecret}</code><Button className="ms-2" size="sm" variant="ghost" onClick={()=>setOneTimeSecret("")}>{t("enterprise.hide")}</Button></section>}
          </div>

          <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-white/95 px-2 py-2 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95 lg:hidden"><div className="mx-auto grid max-w-xl grid-cols-4 gap-1 text-[10px] text-muted-foreground"><BottomNavLink href="#overview" label={copy("Home","الرئيسية")} icon={<ShieldCheck />} active /><BottomNavLink href="#security-alerts" label={copy("Alerts","التنبيهات")} icon={<Bell />} badge={summary?.openIncidents||undefined} /><BottomNavLink href="#audit-log" label={copy("Audit Log","سجل التدقيق")} icon={<ClipboardList />} /><BottomNavLink href="#administration" label={copy("More","المزيد")} icon={<KeyRound />} /></div></nav>
        </div>
      </div>
    </main>
  );

}

function Step({ text }: { text: string }) { return <div className="flex items-center gap-2 rounded-xl bg-white/70 px-3 py-2 text-sm dark:bg-white/5"><Check className="h-4 w-4 text-emerald-500" />{text}</div>; }
function NavLink({ href, icon, label, active, badge }: { href: string; icon: ReactNode; label: string; active?: boolean; badge?: number }) { return <a href={href} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] ${active ? "bg-blue-500/15 font-semibold text-white" : "text-slate-300 hover:bg-white/5 hover:text-white"}`}>{icon}<span className="min-w-0 flex-1 truncate">{label}</span>{badge ? <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{badge}</span> : null}</a>; }
function DrawerLink({ href, icon, label, badge }: { href: string; icon: ReactNode; label: string; badge?: number }) { return <a href={href} onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")} className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-slate-200 hover:bg-white/10">{icon}<span className="min-w-0 flex-1 truncate">{label}</span>{badge ? <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{badge}</span> : null}</a>; }
function BottomNavLink({ href, icon, label, active, badge }: { href: string; icon: ReactNode; label: string; active?: boolean; badge?: number }) { return <a href={href} className={`relative flex flex-col items-center gap-1 rounded-lg py-1.5 ${active ? "bg-blue-50 font-medium text-blue-600 dark:bg-blue-950/30" : "text-muted-foreground"}`}>{icon}{badge ? <span className="absolute top-0.5 ms-5 rounded-full bg-red-500 px-1.5 py-0.5 text-[9px] font-bold text-white">{badge}</span> : null}<span>{label}</span></a>; }
function MenuIcon() { return <span className="flex flex-col gap-1"><span className="block h-0.5 w-4 bg-current" /><span className="block h-0.5 w-4 bg-current" /><span className="block h-0.5 w-4 bg-current" /></span>; }
function OverviewCard({ icon, title, value, status, tone, progress }: { icon: ReactNode; title: string; value: string | number; status: string; tone: "blue" | "violet" | "green"; progress?: number }) { const toneClass = tone === "green" ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/30" : tone === "violet" ? "bg-violet-50 text-violet-600 dark:bg-violet-950/30" : "bg-blue-50 text-blue-600 dark:bg-blue-950/30"; return <div className="rounded-xl border bg-white p-4 shadow-sm dark:bg-slate-950/20"><div className="flex items-center gap-2"><span className={`grid h-9 w-9 place-items-center rounded-lg ${toneClass}`}>{icon}</span><span className="truncate text-xs font-semibold">{title}</span></div><div className="mt-4 flex items-end justify-between gap-3"><div><p className="text-2xl font-bold">{value}</p><p className="mt-1 text-[10px] text-muted-foreground">{status}</p></div><span className="h-2 w-2 rounded-full bg-emerald-500" /></div>{progress !== undefined ? <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} /></div> : null}</div>; }
function SectionHeading({ title, description, icon }: { title: string; description: string; icon: ReactNode }) { return <div className="mb-4"><h2 className="flex items-center gap-2 text-lg font-bold"><span className="grid h-8 w-8 place-items-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/30">{icon}</span>{title}</h2><p className="mt-1 text-xs text-muted-foreground">{description}</p></div>; }
function SettingRow({ icon, title, value }: { icon: ReactNode; title: string; value: string | number }) { return <div className="flex items-center gap-3 rounded-xl border px-3 py-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/30">{icon}</span><span className="min-w-0 flex-1 truncate text-xs font-medium">{title}</span><span className="shrink-0 rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">{value}</span></div>; }
function SecurityDetailRow({ icon, title, detail, value, danger }: { icon: ReactNode; title: string; detail: string; value: string | number; danger?: boolean }) { return <div className="flex items-center gap-3 rounded-xl border px-3 py-3.5"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/30">{icon}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{title}</p><p className="mt-0.5 truncate text-[10px] text-muted-foreground">{detail}</p></div><span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-medium ${danger ? "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300" : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"}`}>{value}</span></div>; }
function EmailTile({ icon, title, status, detail }: { icon: ReactNode; title: string; status: string; detail: string }) { return <div className="rounded-xl border bg-slate-50/60 p-3 dark:bg-slate-950/30"><div className="flex items-center gap-2"><span className="grid h-8 w-8 place-items-center rounded-lg bg-blue-100 text-blue-600 dark:bg-blue-950/50">{icon}</span><span className="truncate text-xs font-semibold">{title}</span></div><div className="mt-3 flex items-center gap-1.5 text-xs font-semibold text-emerald-600"><span className="h-2 w-2 rounded-full bg-emerald-500" />{status}</div><p className="mt-1 text-[10px] text-muted-foreground">{detail}</p></div>; }
function SessionRow({ session, locale, copy }: { session: { id?: string; name?: string; email?: string; deviceName?: string; userAgent?: string; location?: string; status?: string; lastUsedAt?: string; createdAt?: string }; locale: string; copy: (en: string, ar: string) => string }) { return <div className="rounded-xl border p-3.5"><div className="flex items-start gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/30"><MonitorSmartphone className="h-5 w-5" /></div><div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate text-sm font-semibold">{session.name || session.email || copy("User session", "جلسة مستخدم")}</p><p className="truncate text-xs text-muted-foreground"><bdi dir="ltr">{session.email || "—"}</bdi></p></div><span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700">{session.status || copy("Active", "نشط")}</span></div><p className="mt-2 truncate text-xs text-muted-foreground">{session.deviceName || copy("Unknown device", "جهاز غير معروف")} · {session.userAgent || copy("Unknown browser", "متصفح غير معروف")}</p><p className="mt-1 truncate text-[11px] text-muted-foreground">{session.location || "—"} · {session.lastUsedAt || session.createdAt ? formatDate(session.lastUsedAt || session.createdAt || new Date().toISOString(), locale) : "—"}</p></div></div></div>; }
function AlertFilter({ label, active, tone }: { label: string; active?: boolean; tone?: string }) { return <button type="button" className={`rounded-full border px-3 py-1.5 text-[10px] font-medium ${active ? "bg-blue-600 text-white" : tone === "critical" ? "border-red-200 text-red-600" : tone === "warning" ? "border-amber-200 text-amber-700" : tone === "resolved" ? "border-emerald-200 text-emerald-700" : "border-blue-200 text-blue-700"}`}>{label}</button>; }
function AlertRow({ incident, locale, copy }: { incident: SecurityIncident; locale: string; copy: (en: string, ar: string) => string }) { const severity=String(incident.severity).toLowerCase(); const resolved=["resolved","closed"].includes(String(incident.status).toLowerCase()); const kind=resolved?"resolved":severity==="critical"||severity==="high"?"critical":severity==="medium"?"warning":"info"; const cls=kind==="critical"?"bg-red-50 text-red-600":kind==="warning"?"bg-amber-50 text-amber-700":kind==="resolved"?"bg-emerald-50 text-emerald-700":"bg-blue-50 text-blue-700"; const label=kind==="critical"?copy("Critical","حرج"):kind==="warning"?copy("Warning","تحذير"):kind==="resolved"?copy("Resolved","تم الحل"):copy("Info","معلومة"); return <div className="rounded-2xl border p-4"><div className="flex items-start gap-3"><div className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${cls}`}>{kind==="critical"?<ShieldAlert className="h-4 w-4"/>:kind==="resolved"?<Check className="h-4 w-4"/>:<Bell className="h-4 w-4"/>}</div><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${cls}`}>{label}</span><p className="font-medium">{incident.title}</p></div><span className="text-[10px] text-muted-foreground">{formatDate(incident.createdAt,locale)}</span></div><p className="mt-1 text-xs leading-5 text-muted-foreground">{incident.description || copy("No additional details","لا توجد تفاصيل إضافية")}</p><div className="mt-2 flex flex-wrap gap-2 text-[10px] text-muted-foreground"><span><bdi dir="ltr">{(incident as SecurityIncident & { userEmail?: string; actorEmail?: string }).userEmail || (incident as SecurityIncident & { actorEmail?: string }).actorEmail || "—"}</bdi></span><span>·</span><span>{copy("Security event","حدث أمني")}</span><span>·</span><span>{incident.status}</span></div></div></div></div>; }
function AuditRow({ log, locale, copy }: { log: { id: string; action: string; success: boolean; createdAt: string }; locale: string; copy: (en: string, ar: string) => string }) {
  const data = log as typeof log & { user?: string; email?: string; resource?: string; ip?: string; device?: string; userAgent?: string };
  return <div className="grid grid-cols-[1.15fr_1.1fr_1.2fr_1.1fr_1.2fr_.8fr] gap-2 border-t px-3 py-3 text-xs">
    <span className="text-muted-foreground">{formatDate(log.createdAt, locale)}</span>
    <span className="truncate"><bdi dir="ltr">{data.user || data.email || "—"}</bdi></span>
    <span className="truncate font-medium">{log.action}</span>
    <span className="truncate">{data.resource || "—"}</span>
    <span className="truncate"><bdi dir="ltr">{data.ip || data.device || data.userAgent || "—"}</bdi></span>
    <span className={log.success ? "font-medium text-emerald-600" : "font-medium text-red-600"}>{log.success ? copy("Success","نجاح") : copy("Failed","فشل")}</span>
  </div>;
}
function SummaryCard({ icon, label, value, detail, tone="blue" }: { icon: ReactNode; label: string; value: string|number; detail: string; tone?: "blue"|"red" }) { return <div className="rounded-2xl border bg-white p-4 shadow-sm dark:bg-slate-900"><div className="flex items-center justify-between"><span className={`grid h-9 w-9 place-items-center rounded-xl ${tone==="red"?"bg-red-50 text-red-600":"bg-blue-50 text-blue-600"}`}>{icon}</span><span className="text-[10px] text-muted-foreground">{label}</span></div><p className="mt-3 text-2xl font-bold">{value}</p><p className="mt-1 text-[11px] text-muted-foreground">{detail}</p></div>; }
function PolicyTile({ title, value, detail }: { title: string; value: string; detail: string }) { return <div className="rounded-xl border bg-slate-50/70 p-4 dark:bg-slate-950/50"><div className="text-xs font-semibold">{title}</div><div className="mt-2 text-lg font-bold"><bdi dir="auto">{value}</bdi></div><p className="mt-1 text-[11px] leading-5 text-muted-foreground">{detail}</p></div>; }
function Metric({ label, value }: { label: string; value: string|number }) { return <div className="rounded-xl border bg-slate-50/60 p-3 dark:bg-slate-950/30"><p className="truncate text-[10px] text-muted-foreground">{label}</p><p className="mt-1 text-lg font-bold">{value}</p></div>; }
function Panel({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) { return <section className="rounded-2xl border bg-white p-4 shadow-sm dark:bg-slate-900 sm:p-5"><h2 className="mb-4 flex items-center gap-2 text-[15px] font-bold">{icon}<span>{title}</span></h2>{children}</section>; }
function Empty({ text }: { text: string }) { return <p className="rounded-xl bg-slate-50 p-3 text-sm text-muted-foreground dark:bg-slate-950/40">{text}</p>; }
