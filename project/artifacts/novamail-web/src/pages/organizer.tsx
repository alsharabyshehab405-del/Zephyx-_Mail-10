import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetInboxStatsQueryKey, getListFoldersQueryKey, getListEmailsQueryKey, getGetEmailQueryKey } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { isRtlLocale } from "@/lib/i18n-config";
import { featureRequest } from "@/lib/feature-api";
import { discardQueued, queuedFor, flushQueued } from "@/lib/outlook-outbox";
import { ComposeModal } from "@/components/compose-modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Folder = {id:string;name:string;parent:string;color:string};
type Contact = {id:string;name:string;email:string;phone:string};
const base="/productivity/organizer/";
const empty={id:"",name:"",parent:"",color:"#8055dd",email:"",phone:""};
const selectClass="min-h-11 min-w-0 max-w-full rounded-xl border bg-background px-3 text-sm";
const indices=new WeakMap<Folder[],Map<string,Folder>>();
function indexFolders(rows:Folder[]){
  const saved=indices.get(rows);
  if(saved)return saved;
  const index=new Map(rows.map(f=>[f.id,f] as const));
  indices.set(rows,index);
  return index;
}
export function folderPath(f:Folder,rows:Folder[]) {
  const map=indexFolders(rows);
  const names:string[]=[];
  const visited=new Set<string>();
  let current:Folder|undefined=f;
  while(current && !visited.has(current.id)){
    visited.add(current.id);
    names.unshift(current.name);
    current=map.get(current.parent);
  }
  return names.join(" / ");
}
function useFolders(enabled:boolean) {
  const {user}=useAuth();
  return useQuery({queryKey:["organizer-folders",user?.id],enabled:!!user && enabled,retry:false,
    queryFn:()=>featureRequest<Folder[]>(base+"folders")});
}

export function FileMessage({id,folder}:{id:string;folder?:string|null}) {
  const {t}=useI18n();
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const folders=useFolders(open);
  const cache=useQueryClient();
  async function file(value:string) {
    setBusy(true);setFailed(false);
    try{
      await featureRequest(base+"file/"+encodeURIComponent(id),{method:"PATCH",body:JSON.stringify({folder:value})});
      await Promise.all([getListEmailsQueryKey(),getGetEmailQueryKey(id),getGetInboxStatsQueryKey(),getListFoldersQueryKey()].map(queryKey=>cache.invalidateQueries({queryKey})));
      setOpen(false);
    }catch{setFailed(true)}finally{setBusy(false)}
  }
  return <details onToggle={e=>setOpen(e.currentTarget.open)} open={open} className="text-sm">
    <summary className="cursor-pointer py-2 font-semibold">{t("navigation.myFolders")}</summary>
    {folders.isLoading ? t("common.loading") : folders.isError ? <button onClick={()=>void folders.refetch()}>{t("common.retry")}</button> :
    <select aria-label={t("navigation.myFolders")} className={selectClass+" w-full"} value={folder ?? ""} disabled={busy} onChange={e=>void file(e.target.value)}>
      <option value="">{t("provider.noFolder")}</option>
      {(folders.data??[]).map(f=><option key={f.id} value={f.id}>{folderPath(f,folders.data??[])}</option>)}
    </select>}
    <Link className="block py-2 text-primary" href="/folders">{t("provider.createFolder")}</Link>
    {failed && <p role="alert">{t("common.error")}</p>}
  </details>;
}

export default function Organizer({view}:{view:"contacts"|"folders"|"outbox"}) {
  const {t,locale}=useI18n();
  const {user}=useAuth();
  const cache=useQueryClient();
  const isFolder=view==="folders";
  const folders=useFolders(isFolder);
  const contacts=useQuery({queryKey:["organizer-contacts",user?.id],enabled:!!user && view==="contacts",retry:false,
    queryFn:()=>featureRequest<Contact[]>(base+"contacts")});
  const queue=useQuery({queryKey:["personal-outbox",user?.id],enabled:!!user && view==="outbox",networkMode:"always",gcTime:0,
    queryFn:()=>queuedFor(user!.id),retry:false});
  useEffect(()=>{
    if(view!=="outbox")return;
    const update=()=>void queue.refetch();
    window.addEventListener("zephyx:outbox-change",update);
    return ()=>window.removeEventListener("zephyx:outbox-change",update);
  },[view,queue.refetch]);
  const [draft,setDraft]=useState(empty);
  const [editing,setEditing]=useState(false);
  const [address,setAddress]=useState("");
  const [search,setSearch]=useState("");
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const rows=folders.data??[];
  const query=isFolder?folders:view==="contacts"?contacts:queue;
  const label=isFolder?t("inbox.folders"):t("provider."+view);
  function edit(fields:Partial<typeof empty>){
    setDraft({...empty,...fields});setEditing(true);setFailed(false);
    document.getElementById("organizer-start")?.scrollIntoView();
  }
  async function mutate(remove?:string) {
    if(busy || (remove && !window.confirm(t("provider.confirmRemove"))))return;
    setBusy(true);setFailed(false);
    try{
      if(view==="outbox" && user) {
        if(remove)await discardQueued(user.id,remove);
        else await flushQueued(user.id);
      } else {
        const id=remove || draft.id;
        const {name,color,parent,email,phone}=draft;
        await featureRequest(base+view+(id?"/"+encodeURIComponent(id):""),{
          method:remove?"DELETE":id?"PATCH":"POST",
          body:remove?undefined:JSON.stringify(isFolder?{name,color,parent}:{name,email,phone})});
        if(isFolder)await Promise.all([getListFoldersQueryKey(),getGetInboxStatsQueryKey(),getListEmailsQueryKey()].map(queryKey=>cache.invalidateQueries({queryKey})));
      }
      setEditing(false);setDraft(empty);await query.refetch();
    }catch{setFailed(true)}finally{setBusy(false)}
  }
  const list:(Folder|Contact)[]=isFolder?rows:contacts.data??[];
  const visible=list.filter(r=>("parent" in r?folderPath(r,rows):[r.name,r.email,r.phone].join(" ")).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a,b)=>("parent" in a?folderPath(a,rows):a.name).localeCompare("parent" in b?folderPath(b,rows):b.name,locale));
  return <main dir={isRtlLocale(locale)?"rtl":"ltr"} className="mx-auto h-dvh max-w-3xl space-y-4 overflow-y-auto bg-background p-4 pb-24 text-foreground">
    <Link href="/" className="inline-block py-2 text-sm text-primary">{t("navigation.backToInbox")}</Link>
    <header id="organizer-start" className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-bold">{label}</h1>
      {view==="outbox"?<Button disabled={busy || !queue.data?.length} onClick={()=>void mutate()}>{t("common.retry")}</Button>:
        !editing && <Button onClick={()=>edit({})}>＋ {isFolder?t("provider.createFolder"):t("provider.addContact")}</Button>}
    </header>
    {view!=="outbox" && <Input type="search" placeholder={t("workspace.search")} aria-label={t("workspace.search")} value={search} onChange={e=>setSearch(e.target.value)}/>}
    {editing && <form className="grid gap-3 rounded-2xl border bg-card p-4" onSubmit={e=>{e.preventDefault();void mutate()}}>
      <label>{t("provider.displayName")}<Input required maxLength={isFolder?100:150} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      {isFolder?<>
        <label className="grid gap-1">{t("provider.parentFolder")}
          <select className={selectClass} value={draft.parent} onChange={e=>setDraft({...draft,parent:e.target.value})}>
            <option value="">{t("provider.noFolder")}</option>
            {rows.filter(r=>r.id!==draft.id).map(r=><option key={r.id} value={r.id}>{folderPath(r,rows)}</option>)}
          </select>
        </label>
        <input type="color" aria-label={t("provider.color")} className="h-10 w-20" value={draft.color} onChange={e=>setDraft({...draft,color:e.target.value})}/>
      </>:<>
        <label>{t("provider.addresses")}<Input type="email" required dir="ltr" maxLength={254} value={draft.email} onChange={e=>setDraft({...draft,email:e.target.value})}/></label>
        <label>{t("provider.phone")}<Input type="tel" dir="ltr" maxLength={40} value={draft.phone} onChange={e=>setDraft({...draft,phone:e.target.value})}/></label>
      </>}
      <div className="flex gap-2"><Button disabled={busy||!draft.name.trim()}>{t("common.save")}</Button>
        <Button type="button" disabled={busy} variant="outline" onClick={()=>setEditing(false)}>{t("common.cancel")}</Button></div>
    </form>}
    {failed && <p role="alert">{t("common.error")}</p>}
    {query.isLoading?t("common.loading"):query.isError?<Button onClick={()=>void query.refetch()}>{t("common.retry")}</Button>:
      (view==="outbox"?!queue.data?.length:!visible.length) && <p role="status">{t("provider.noResults")}</p>}
    {view==="outbox" && queue.data?.filter(m=>m.owner===user?.id).map(m=><article className="space-y-2 rounded-xl border p-4" key={m.id}>
      <h2 dir="auto" className="break-words font-semibold">{m.payload.subject}</h2>
      <p>{m.problem==="Schedule elapsed"?t("provider.expiredSchedule"):m.problem?t("provider.checkSent"):t("provider.queued")}</p>
      <Button disabled={busy} variant="outline" onClick={()=>void mutate(m.id)}>{t("provider.remove")}</Button>
    </article>)}
    {view!=="outbox" && visible.map(row=><article key={row.id} className="space-y-2 rounded-2xl border bg-card p-4 [overflow-wrap:anywhere]">
      {"parent" in row?<Link href={"/folder/"+encodeURIComponent(row.id)} className="block border-s-4 ps-3 font-semibold" style={{borderColor:row.color}}>{folderPath(row,rows)}</Link>:
        <><h2 className="font-semibold">{row.name}</h2><bdi dir="ltr">{row.email}</bdi> <bdi dir="ltr">{row.phone}</bdi></>}
      <div className="flex flex-wrap gap-2">
        {"parent" in row?<Button variant="outline" disabled={busy||editing} onClick={()=>edit({parent:row.id})}>＋ {t("provider.children")}</Button>:
          <Button onClick={()=>setAddress(row.email)}>{t("navigation.compose")}</Button>}
        <Button variant="outline" disabled={busy||editing} onClick={()=>edit(row)}>{t("provider.edit")}</Button>
        <Button variant="ghost" disabled={busy||editing} onClick={()=>void mutate(row.id)}>{t("provider.deleteItem")}</Button>
      </div>
    </article>)}
    {address && <ComposeModal open defaultTo={address} onOpenChange={value=>{if(!value)setAddress("")}}/>}
  </main>;
}
