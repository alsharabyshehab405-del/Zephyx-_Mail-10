import "./provider-mail.css";
import { isRtlLocale } from "@/lib/i18n-config";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowLeft, Settings, Mail, Star, Paperclip, CalendarDays, Users, Folder, Inbox as InboxIcon, Send, Archive, FileText, Trash2, AlertOctagon, ChevronDown, SlidersHorizontal } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { getGmailStatus } from "@/lib/gmail-api";
import { OutlookBrowser } from "@/components/outlook-browser";
import Inbox from "./inbox";

type Provider = "outlook" | "gmail";
type Account = { id: string; email: string; syncStatus: string };
type Status = { configured: boolean; accounts: Account[]; migrationRequired?: boolean };

async function loadStatus(provider: Provider): Promise<Status> {
  if (provider === "outlook")
    return customFetch<Status>("/api/outlook/status", { responseType: "json" });
  const gmail = await getGmailStatus();
  return {
    configured: gmail.configured,
    migrationRequired: gmail.migrationRequired,
    accounts: (gmail.accounts ?? []).map(a => ({ id: a.id, email: a.emailAddress, syncStatus: a.syncStatus })),
  };
}

const graphFolders = new Map([
  ["sent", "sentitems"], ["archive", "archive"], ["spam", "junkemail"], ["trash", "deleteditems"],
]);
const folders = [
  ["inbox", InboxIcon, "folder.inbox"], ["starred", Star, "folder.starred"],
  ["sent", Send, "folder.sent"], ["drafts", FileText, "folder.drafts"],
  ["archive", Archive, "folder.archive"], ["spam", AlertOctagon, "folder.spam"],
  ["trash", Trash2, "folder.trash"],
] as const;
const tabs = [
  ["mail", Mail, "provider.mail"], ["unread", SlidersHorizontal, "inbox.unread"],
  ["files", Paperclip, "email.attachments"], ["folders", Folder, "inbox.folders"],
  ["calendar", CalendarDays, "navigation.calendar"], ["contacts", Users, "provider.contacts"],
] as const;

export default function ProviderMail({ provider }: { provider: Provider }) {
  const { user } = useAuth();
  const { locale, t } = useI18n();
  const rtl = isRtlLocale(locale);
  const outlook = provider === "outlook";
  const name = outlook ? "Outlook" : "Gmail";
  const [selected, select] = useState("");
  const [folder, setFolder] = useState("inbox");
  const [tab, setTab] = useState("mail");
  const status = useQuery({
    queryKey: ["provider-mail", user?.id, provider],
    queryFn: () => loadStatus(provider),
    enabled: !!user,
    staleTime: 15_000,
    retry: 1,
  });
  const accounts = (status.data?.accounts ?? []).filter(a => !!a.id && a.id !== "all" && a.id !== "local" && (a.syncStatus === "connected" || a.syncStatus === "syncing"));
  const current = selected ? accounts.find(a => a.id === selected) : accounts[0];
  const ready = status.data?.configured && !status.data.migrationRequired;
  const graphFolder = outlook && tab === "mail" ? graphFolders.get(folder) : undefined;
  const remote = !!graphFolder || (outlook && ["folders","calendar","contacts","focused","other","drafts"].includes(tab));
  const accent = outlook ? "bg-blue-600 text-white" : "bg-rose-600 text-white";
  const ink = outlook ? "text-blue-700 dark:text-blue-300" : "text-rose-700 dark:text-rose-300";
  const pill = outlook ? "bg-blue-500/15" : "bg-rose-500/15";
  const available = !!current && ready;
  const message = status.data?.migrationRequired ? (t("provider.migration"))
    : !ready ? (t("provider.setup"))
    : (t("provider.link"));
  return <main data-provider={provider} dir={rtl ? "rtl" : "ltr"} className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
    <header className="shrink-0 border-b bg-card">
      <div className="mx-auto flex max-w-screen-xl items-center gap-2 px-3 py-2">
        <Link href="/" className="rounded-full p-2 hover:bg-muted" aria-label="Zephyx Mail"><ArrowLeft className="size-5 rtl:rotate-180"/></Link>
        <div aria-hidden="true" className={"grid size-10 shrink-0 place-items-center rounded-2xl " + accent}><Mail className="size-5"/></div>
        <div className="min-w-0 flex-1">
          <h1 dir="ltr" className={"text-base font-bold " + (rtl ? "text-right" : "text-left")}>{name}</h1>
          {accounts.length > 1 || (accounts.length > 0 && !current) ?
            <label className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <select dir="ltr" className="min-w-0 max-w-full truncate appearance-none bg-card" value={current?.id ?? ""}
                aria-label={t("provider.select")}
                onChange={e => { select(e.target.value); setFolder("inbox"); setTab("mail"); }}>
                {!current && <option value="" disabled>{t("provider.select")}</option>}
                {accounts.map(a => <option key={a.id} value={a.id}>{a.email}</option>)}
              </select><ChevronDown className="size-3 shrink-0"/>
            </label> : <bdi className={"block truncate text-xs text-muted-foreground " + (rtl ? "text-right" : "text-left")}>{current?.email ?? "Zephyx Mail"}</bdi>}
        </div>
        <Link href={outlook ? "/gmail" : "/outlook"} className="rounded-full border px-3 py-2 text-xs font-semibold">{outlook ? "Gmail" : "Outlook"}</Link>
        <Link href="/settings" className="rounded-full p-2 hover:bg-muted" aria-label={t("navigation.settings")}><Settings className="size-5"/></Link>
      </div>
      {available && <div className="flex gap-2 px-3 pb-2 md:hidden">
        <label className={"flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 " + pill + " " + ink}>
          <Folder className="size-4 shrink-0"/>
          <select aria-label={t("inbox.folders")} value={remote && ["folders","calendar","contacts"].includes(tab) ? "" : folder}
            className="h-11 min-w-0 flex-1 truncate bg-transparent font-semibold [&>option]:bg-background [&>option]:text-foreground"
            onChange={e => { const id = e.target.value; setFolder(id); setTab(outlook && id === "drafts" ? id : "mail"); }}>
            <option disabled value="">{t("inbox.folders")}</option>
            {folders.map(([id,,label]) => <option key={id} value={id}>{t(label)}</option>)}
          </select>
        </label>
        <button type="button" aria-pressed={tab === "mail" && folder === "starred"}
          className={"grid size-11 shrink-0 place-items-center rounded-xl border " + (folder === "starred" ? "text-amber-500" : "")}
          aria-label={t("folder.starred")} onClick={() => { setTab("mail"); setFolder(folder === "starred" ? "inbox" : "starred"); }}>
          <Star className={folder === "starred" ? "size-5 fill-current" : "size-5"}/>
        </button>
      </div>}
      {available && <nav className="provider-folders hidden md:flex gap-1 overflow-x-auto px-3 pb-2 [justify-content:safe_center]" aria-label={t("inbox.folders")}>
        {folders.map(([id, Icon, label]) => {
          const active = graphFolder ? folder === id : remote ? id === tab || (id === "inbox" && ["focused", "other"].includes(tab)) : id === folder;
          return <button type="button" key={id} aria-pressed={active}
            onClick={() => { setFolder(id); setTab(outlook && id === "drafts" ? "drafts" : "mail"); }}
            className={"flex shrink-0 items-center gap-1.5 rounded-full px-3 py-2 text-sm font-medium " + (active ? pill + " " + ink : "text-muted-foreground hover:bg-muted")}>
            <Icon className="size-4"/>{t(label)}
          </button>;
        })}
      </nav>}
    </header>
    {status.isLoading ? <p role="status" className="m-auto">{t("common.loading")}</p>
    : status.isError ? <button className="m-auto rounded-xl border p-3" onClick={() => void status.refetch()}>{t("common.retry")}</button>
    : !current || !ready ? <section className="m-auto flex max-w-sm flex-col items-center gap-4 px-6 text-center">
      <Mail className={"size-12 " + ink}/><h2 className="text-xl font-semibold">{name}</h2>
      <p className="text-sm text-muted-foreground">{message}</p>
      <Link href="/settings" className={"rounded-xl px-5 py-3 text-sm font-semibold " + accent}>{t("navigation.settings")}</Link>
    </section>
    : <>
      {outlook && folder === "inbox" && ["mail","focused","other"].includes(tab) && <div className="provider-focus flex shrink-0 flex-wrap justify-center gap-x-5 border-b text-sm">
        {([["mail","inbox.smartAll"],["focused","provider.focused"],["other","provider.other"]] as const).map(([id,label]) =>
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
            className={"border-b-2 py-2 " + (tab === id ? "border-current font-semibold " + ink : "border-transparent text-muted-foreground")}>
            {t(label)}
          </button>)}
      </div>}
      {remote ? <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-4">
          <OutlookBrowser key={[current.id,tab,folder].join(":")} accountId={current.id} initialView={graphFolder ? "messages" : tab} initialFolder={graphFolder}/>
        </div>
      </div> : <>
        <Inbox key={[current.id,folder,tab].join(":")} mailbox={{ accountId: current.id, folder, provider, tab }}/>
      </>}
      <nav aria-label={name} className="provider-dock flex shrink-0 overflow-x-auto [justify-content:safe_center] gap-1 border-t bg-card px-1 pt-1 [padding-bottom:max(4px,env(safe-area-inset-bottom))] [justify-content:safe_center] md:gap-8">
        {tabs.filter((_, i) => outlook || i < 3).map(([id, Icon, label]) => {
          const active = id === tab || (id === "mail" && ["drafts","focused","other"].includes(tab));
          return <button key={id} type="button" aria-pressed={active} className={"flex min-w-14 grow shrink-0 flex-col items-center gap-1 px-1 py-1 text-xs " + (active ? ink + " font-bold" : "text-muted-foreground")}
            onClick={() => { setTab(id); setFolder("inbox"); }}>
            <span className={"rounded-full px-3 py-1 " + (active ? pill : "")}><Icon className="size-5"/></span>{t(label)}
          </button>;
        })}
      </nav>
    </>}
  </main>;
}
