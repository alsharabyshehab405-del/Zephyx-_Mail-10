import { MailMemory } from "./mail-memory";
import { MailTranslation } from "./mail-translation";
import { MailText } from "./mail-text";
import { useI18n } from "@/hooks/use-i18n";
import { isRtlLocale, formatLocaleDateTime, type Locale } from "@/lib/i18n-config";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { OutlookFiles } from "./outlook-files";
import { OutlookEditor, type EditorKind } from "./outlook-editor";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";

const folderLabels = new Map<string, string>([
  ["Inbox", "folder.inbox"], ["Sent Items", "folder.sent"], ["Drafts", "folder.drafts"], ["Outbox", "provider.outbox"],
  ["Archive", "folder.archive"], ["Conversation History", "provider.history"], ["Deleted Items", "folder.trash"], ["Junk Email", "folder.spam"],
]);
const views = {
  drafts: "folder.drafts", folders: "inbox.folders", focused: "provider.focused",
  other: "provider.other", calendar: "navigation.calendar", contacts: "provider.contacts", search: "workspace.search",
} as const;
type Entry = { sender?: string; address?: string; unread?: boolean; starred?: boolean; id: string; title: string; detail: string; url?: string; date?: string; children: number; canRespond?: boolean };
function localDate(raw: string, locale: Locale) {
  const date = new Date(raw);
  return Number.isNaN(date.valueOf()) ? "" : formatLocaleDateTime(date, locale);
}

function MailRow({ item, accountId }: { item: Entry; accountId: string }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const body = useQuery({
    queryKey: ["outlook-reader", accountId, item.id],
    enabled: open, gcTime: 0, retry: false,
    queryFn: () => customFetch<{ text: string; files: boolean }>(
      "/api/outlook/accounts/" + encodeURIComponent(accountId) + "/reader/" + encodeURIComponent(item.id),
      { responseType: "json" }),
  });
  const title = item.title || (t("email.noSubject"));
  const name = item.sender || (t("provider.unknown"));
  return <>
    <button type="button" onClick={() => setOpen(true)}
      className="block w-full min-w-0 space-y-1 rounded-md py-2 text-start [overflow-wrap:anywhere] hover:bg-muted/30">
      <span className="flex items-center gap-2">
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/20 font-semibold">
          {Array.from(name.trim())[0]?.toLocaleUpperCase(locale)}
        </span>
        <bdi className="min-w-0 flex-1 truncate font-semibold">{name}</bdi>
        {item.unread && <span className="text-primary" aria-label={t("inbox.unread")}>●</span>}
        {item.starred && <span className="text-yellow-500" aria-label={t("folder.starred")}>★</span>}
      </span>
      <bdi className={item.unread ? "block font-bold" : "block"}>{title}</bdi>
      <bdi className="line-clamp-2 text-sm text-muted-foreground">{item.detail}</bdi>
      {item.date && <time className="block text-xs text-muted-foreground" dateTime={item.date}>{localDate(item.date, locale)}</time>}
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent dir={isRtlLocale(locale) ? "rtl" : "ltr"} className="max-h-[85dvh] w-[94vw] gap-3 overflow-y-auto p-4 pt-12 [overflow-wrap:anywhere]">
        <DialogTitle dir="auto">{title}</DialogTitle>
        <DialogDescription><bdi>{name}</bdi> <bdi>{item.address}</bdi>
          {item.date && <span className="block">{localDate(item.date, locale)}</span>}
        </DialogDescription>
        {body.isLoading && <p role="status">{t("common.loading")}</p>}
        {body.isError && <Button type="button" onClick={() => void body.refetch()}>{t("common.retry")}</Button>}
        {body.data?.text && <MailMemory read={()=>({id:item.id,subject:title,text:body.data?.text||"",
          sender:name,date:item.date,provider:"Outlook",role:"unknown",files:body.data?.files})}/>}
        {body.data && <MailTranslation key={item.id} text={body.data.text}><article dir="auto" className="min-w-0 whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]">
          {body.data.text ? <MailText text={body.data.text} /> : t("provider.emptyBody")}
        </article></MailTranslation>}
        {body.data?.files && <OutlookFiles accountId={accountId} emailId={item.id} />}
      </DialogContent>
    </Dialog>
  </>;
}

export function OutlookBrowser({ accountId, initialView = "", initialFolder = "" }: { accountId: string; initialView?: string; initialFolder?: string }) {
  const { t, locale } = useI18n();
  const [location, setLocation] = useState({ view: initialView, folder: initialFolder, cursor: "", search: "" });
  const [input, setInput] = useState("");
  const open = (view: string, folder = "", search = "") => setLocation({ view, folder, search, cursor: "" });
  const { view, folder, cursor, search } = location;
  const [folderName, setFolderName] = useState("");
  const client = useQueryClient();
  const base = "/api/outlook/accounts/" + encodeURIComponent(accountId);
  const [editor,setEditor] = useState<{kind:EditorKind;id?:string}>();
  const [moving,setMoving] = useState("");
  const refresh = () => client.invalidateQueries({queryKey:["outlook-browser",accountId]});
  const action = useMutation({
    mutationFn: (op:{path:string;data:Record<string,string>}) => customFetch(base + "/" + op.path,{
      method:"POST", headers:{"Content-Type":"application/json"},body:JSON.stringify(op.data),responseType:"auto"}),
    onSuccess:() => { setMoving(""); void refresh(); },
  });
  const mailView = ["messages", "focused", "other", "search", "drafts"].includes(view);
  const editable = view === "calendar" || view === "contacts" || view === "drafts";
  const createFolder = useMutation({
    mutationFn: () => customFetch("/api/outlook/accounts/" + encodeURIComponent(accountId) + "/folders", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: folderName }), responseType: "json",
    }),
    onSuccess: () => {
      setFolderName("");
      open("folders");
      void client.invalidateQueries({ queryKey: ["outlook-browser", accountId] });
    },
  });
  const result = useQuery({
    queryKey: ["outlook-browser", accountId, location],
    enabled: Boolean(view && (view !== "search" || search)),
    queryFn: () => customFetch<{ items: Entry[]; nextCursor: string | null }>(
      "/api/outlook/accounts/" + encodeURIComponent(accountId) + "/browse/" + view + "?" +
      new URLSearchParams({ folder, q: search, cursor }), { responseType: "json" }),
  });
  return <div className="space-y-3 [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-2">
    <div className="flex flex-wrap gap-2">
      {initialView && view !== initialView && <Button variant="outline" onClick={() => open(initialView, initialFolder)}>{t("provider.back")}</Button>}
      {Object.entries(views).filter(([name]) => !initialView || name === "search" || name === "folders").map(([name, labels]) => <Button key={name} variant="outline"
        aria-pressed={view === name} onClick={() => open(view === name ? initialView : name, view === name ? initialFolder : "")}>{t(labels)}{name === "calendar" && " · " + t("provider.days")}</Button>)}
    </div>
    {editable && <Button onClick={() => setEditor({kind:view})}>{t("enterprise.create")}</Button>}
    {editor && <OutlookEditor key={editor.kind + (editor.id ?? "")} base={base} kind={editor.kind} id={editor.id}
      close={() => setEditor(undefined)} saved={() => { setEditor(undefined); void refresh(); }} />}
    {moving && <Button variant="ghost" onClick={() => setMoving("")}>{t("common.cancel")}</Button>}
    {action.isError && <p role="alert">{t("provider.failed")} <bdi>{action.error.message}</bdi></p>}
    {view === "folders" && <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (folderName.trim()) createFolder.mutate(); }}>
      <input className="min-w-0 basis-36 grow rounded border bg-background px-2" value={folderName} maxLength={255}
        placeholder={t("provider.newFolder")} onChange={e => setFolderName(e.target.value)} />
      <Button type="submit" disabled={createFolder.isPending || !folderName.trim()}>{t("provider.createFolder")}</Button>
    </form>}
    {createFolder.isError && <p role="alert">{t("provider.failed")} <bdi>{createFolder.error.message}</bdi></p>}
    {view === "search" && <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (input.trim()) open("search", "", input.trim()); }}>
      <input className="min-w-0 basis-36 grow rounded border bg-background px-2" aria-label={t("inbox.search")} maxLength={200}
        value={input} onChange={e => setInput(e.target.value)} />
      <Button type="submit">{t("workspace.search")}</Button>
    </form>}
    {result.isFetching && <p role="status">{t("common.loading")}</p>}
    {result.isError && <p role="alert">{t("provider.failed")} <bdi>{result.error.message}</bdi></p>}
    {result.data?.items.length === 0 && <p>{t("provider.noResults")}</p>}
    {result.data?.items.map(item => <div key={accountId + ":" + item.id} className="min-w-0 space-y-2 border-b py-2">
      {view === "folders" ? <>
        <Button variant="outline" onClick={() => open("messages", item.id)}>{!folder && folderLabels.has(item.title) ? t(folderLabels.get(item.title)!) : item.title}</Button>
        {item.children > 0 && <Button variant="ghost" onClick={() => open("folders", item.id)}>{t("provider.children")}</Button>}
      </> : mailView ? <MailRow item={item} accountId={accountId} /> : item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title || (t("provider.open"))}</a> : <strong>{item.title}</strong>}
      {editable && <Button variant="ghost" onClick={() => setEditor({kind:view,id:item.id})}>{t("provider.edit")}</Button>}
      {["messages","focused","other","search"].includes(view) && <Button variant="outline" onClick={() => {setMoving(item.id); open("folders");}}>
        {t("provider.move")}
      </Button>}
      {view === "folders" && moving && <Button disabled={action.isPending} onClick={() => action.mutate({path:"move",data:{id:moving,folder:item.id}})}>
        {t("provider.moveHere")}
      </Button>}
      {view === "calendar" && item.canRespond && ["accept","tentativelyAccept","decline"].map((value) =>
        <Button key={value} variant="outline" disabled={action.isPending} onClick={() => action.mutate({path:"meeting-response",data:{id:item.id,action:value}})}>
          {t("provider." + value)}
        </Button>)}
      {!mailView && item.detail && <p dir="auto" className="line-clamp-2">{item.detail}</p>}
      {!mailView && item.date && <small>{localDate(view === "calendar" && !/(Z|[+-]\d\d:\d\d)$/i.test(item.date) ? item.date + "Z" : item.date, locale)}</small>}
    </div>)}
    {result.data?.nextCursor != null && <Button variant="outline" onClick={() => setLocation({ ...location, cursor: result.data!.nextCursor! })}>{t("provider.next")}</Button>}
    {Boolean(cursor) && <Button variant="ghost" onClick={() => setLocation({ ...location, cursor: "" })}>{t("provider.first")}</Button>}
  </div>;
}
