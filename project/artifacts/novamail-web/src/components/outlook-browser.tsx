import { OutlookEditor, type EditorKind } from "./outlook-editor";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";

const views = {
  drafts: ["مسودات Outlook", "Outlook drafts"], folders: ["المجلدات", "Folders"], focused: ["المركّز عليه", "Focused"],
  other: ["أخرى", "Other"], calendar: ["تقويم ٣٠ يومًا", "30-day calendar"],
  contacts: ["جهات الاتصال", "Contacts"], search: ["البحث في Outlook", "Search Outlook"],
} as const;
type Entry = { id: string; title: string; detail: string; url?: string; date?: string; children: number; canRespond?: boolean };
export function OutlookBrowser({ accountId, ar }: { accountId: string; ar: boolean }) {
  const [location, setLocation] = useState({ view: "", folder: "", cursor: "", search: "" });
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
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {Object.entries(views).map(([name, labels]) => <Button key={name} variant="outline"
        aria-pressed={view === name} onClick={() => open(view === name ? "" : name)}>{labels[ar ? 0 : 1]}</Button>)}
    </div>
    {editable && <Button onClick={() => setEditor({kind:view})}>{ar ? "إنشاء" : "Create"}</Button>}
    {editor && <OutlookEditor key={editor.kind + (editor.id ?? "")} base={base} kind={editor.kind} id={editor.id} ar={ar}
      close={() => setEditor(undefined)} saved={() => { setEditor(undefined); void refresh(); }} />}
    {moving && <Button variant="ghost" onClick={() => setMoving("")}>{ar ? "إلغاء نقل الرسالة" : "Cancel move"}</Button>}
    {action.isError && <p role="alert">{action.error.message}</p>}
    {view === "folders" && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (folderName.trim()) createFolder.mutate(); }}>
      <input className="min-w-0 flex-1 rounded border bg-background px-2" value={folderName} maxLength={255}
        placeholder={ar ? "اسم المجلد الجديد" : "New folder name"} onChange={e => setFolderName(e.target.value)} />
      <Button type="submit" disabled={createFolder.isPending || !folderName.trim()}>{ar ? "إنشاء مجلد" : "Create folder"}</Button>
    </form>}
    {createFolder.isError && <p role="alert">{createFolder.error.message}</p>}
    {view === "search" && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (input.trim()) open("search", "", input.trim()); }}>
      <input className="min-w-0 flex-1 rounded border bg-background px-2" aria-label={ar ? "كلمات البحث" : "Search terms"} maxLength={200}
        value={input} onChange={e => setInput(e.target.value)} />
      <Button type="submit">{ar ? "بحث" : "Search"}</Button>
    </form>}
    {result.isFetching && <p role="status">{ar ? "جارٍ التحميل…" : "Loading…"}</p>}
    {result.isError && <p role="alert">{result.error.message}</p>}
    {result.data?.items.length === 0 && <p>{ar ? "لا توجد نتائج" : "No results"}</p>}
    {result.data?.items.map(item => <div key={item.id} className="border-b py-2">
      {view === "folders" ? <>
        <Button variant="outline" onClick={() => open("messages", item.id)}>{item.title}</Button>
        {item.children > 0 && <Button variant="ghost" onClick={() => open("folders", item.id)}>{ar ? "المجلدات الفرعية" : "Subfolders"}</Button>}
      </> : item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title || (ar ? "فتح في Outlook" : "Open in Outlook")}</a> : <strong>{item.title}</strong>}
      {editable && <Button variant="ghost" onClick={() => setEditor({kind:view,id:item.id})}>{ar ? "تعديل" : "Edit"}</Button>}
      {["messages","focused","other","search"].includes(view) && <Button variant="outline" onClick={() => {setMoving(item.id); open("folders");}}>
        {ar ? "نقل إلى مجلد…" : "Move to folder…"}
      </Button>}
      {view === "folders" && moving && <Button disabled={action.isPending} onClick={() => action.mutate({path:"move",data:{id:moving,folder:item.id}})}>
        {ar ? "نقل إلى هذا المجلد" : "Move here"}
      </Button>}
      {view === "calendar" && item.canRespond && [["accept","قبول","Accept"],["tentativelyAccept","ربما","Tentative"],["decline","رفض","Decline"]].map(([value,arabic,english]) =>
        <Button key={value} variant="outline" disabled={action.isPending} onClick={() => action.mutate({path:"meeting-response",data:{id:item.id,action:value}})}>
          {ar ? arabic : english}
        </Button>)}
      {item.detail && <p dir="auto" className="line-clamp-2">{item.detail}</p>}
      {item.date && <small>{item.date}</small>}
    </div>)}
    {result.data?.nextCursor != null && <Button variant="outline" onClick={() => setLocation({ ...location, cursor: result.data!.nextCursor! })}>{ar ? "التالي" : "Next"}</Button>}
    {Boolean(cursor) && <Button variant="ghost" onClick={() => setLocation({ ...location, cursor: "" })}>{ar ? "العودة للبداية" : "Back to first page"}</Button>}
  </div>;
}
