import {Comparison,MemoryCenter} from "./memory-center";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { BrainCircuit } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { isRtlLocale } from "@/lib/i18n-config";
import { createTask, featureRequest, listCalendarEvents, listTasks, updateTask } from "@/lib/feature-api";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Mail={thread?:unknown;id:string;text:string;subject:string;date?:string;sender?:string;provider?:string;
  role:"received"|"sent"|"draft"|"unknown";files?:boolean;clipped?:boolean;local?:boolean};
type Citation={index:number;quote:string};
type Item={kind:"pending"|"answered"|"mine"|"theirs"|"risk"|"change"|"answer"|"meeting"|"fulfilled";
  title:string;first:Citation;next:Citation|null;due:string;end:string};
type Report={items:Item[];state:string};
const button="min-h-11 rounded-xl border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const field="min-h-11 min-w-0 w-full rounded-xl border bg-background p-2 text-base";
const card="min-w-0 rounded-2xl border bg-card p-3 space-y-2";
const stamp="✦ Zephyx · ";
function iso(date?:string){
  return date && Number.isFinite(Date.parse(date))?new Date(date).toISOString():"";
}
function localInput(date:string){
  const d=new Date(date);
  return date?new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16):"";
}
function normalize(row:Mail):Mail{
  return {...row,date:iso(row.date),clipped:row.clipped||row.text.length>12000,text:row.text.slice(0,12000)};
}
function warnings(mail:Mail){
  const missing=mail.role==="draft" && !mail.files &&
    /مرفق|أرفقت|ارفق|attach(?:ed|ment)|anhang|anbei|adjunt|pièce jointe|anexo|allegat|вложен|прикреп|ekte|添付|附件|첨부|संलग्न|lampir|منسلک/iu.test(mail.text);
  const sensitive=/(?:password|api[-_ ]?key|otp|passcode|verification code|كلمة المرور|رمز التحقق|رمز الدخول)\s*[:=]?\s*\S{3,}|(?:[0-9][ -]?){13,19}/iu.test(mail.text);
  return {missing,sensitive};
}
export async function checkBeforeSend(draft:{text:string;files:boolean;reply?:string;locale:string},t:(key:string)=>string){
  const local=warnings({...draft,role:"draft",subject:"",id:"draft"});
  const alerts:string[]=[];
  if(local.missing)alerts.push(t("memory.missing"));

  if(local.sensitive)alerts.push(t("memory.sensitive"));
  // Never forward a sensitive draft automatically. Offline sends still get local checks.
  if(!local.sensitive && navigator.onLine && draft.text.trim()){
    try{
      const signal=AbortSignal.timeout(35000);
      const status=await featureRequest<{enabled:boolean}>("/ai/memory/check-enabled",{method:"POST",body:"{}",signal});
      if(status.enabled){
        const report=await featureRequest<Report>("/ai/memory/preflight",{method:"POST",signal,
          body:JSON.stringify({...draft,offset:-new Date().getTimezoneOffset()})});
        if(report.state!=="READY" && report.state!=="OFF")alerts.push(t("email.aiNotConfigured"));
        for(const item of report.items){
          if(["change","pending","risk"].includes(item.kind))alerts.push(t("memory."+item.kind)+" · "+item.title);
        }
        const meetings=report.items.filter(x=>x.kind==="meeting");
        if(meetings.length){
          const {events}=await listCalendarEvents();
          for(const event of events)if(meetings.some(x=>Date.parse(event.startsAt)<Date.parse(x.end) && Date.parse(event.endsAt)>Date.parse(x.due)))
            alerts.push(t("memory.conflict")+" · "+event.title);
        }
      }
    }catch{alerts.push(t("memory.preflight")+" · "+t("common.error"));}
  }
  return !alerts.length || window.confirm(alerts.join("\n")+"\n\n"+t("memory.proceed"));
}

function related(seed?:Mail):Mail[]|undefined {
  if(!seed || !Array.isArray(seed.thread))return;
  const rows:Mail[]=[];
  for(const row of seed.thread){
    if(!row || typeof row.id!=="string" || row.id===seed.id || typeof row.bodyText!=="string" ||
       !row.bodyText.trim() || !["inbox","archive","sent","starred"].includes(row.folder))continue;
    rows.push(normalize({id:row.id,local:/^[0-9a-f-]{36}$/i.test(row.id),subject:String(row.subject||""),
      sender:String(row.from?.email||""),text:row.bodyText,role:row.folder==="sent"?"sent":"received",
      date:row.sentAt||row.createdAt,files:!!row.attachments?.length}));
  }
  return rows.length?rows.slice(-20).reverse():undefined;
}
function Source({mail}:{mail:Mail}){
  const {locale,t}=useI18n();
  return <details className="min-w-0 rounded-lg bg-muted/40 p-2">
    <summary className="cursor-pointer text-sm">
      <bdi>{mail.provider} {mail.sender} {mail.subject || t("email.noSubject")}</bdi>
      <span className="block text-xs text-muted-foreground">{mail.date && new Date(mail.date).toLocaleString(locale)}
        {mail.role==="draft"?" · "+t("folder.drafts"):mail.role==="sent"?" · "+t("folder.sent"):""}</span>
    </summary>
    <p dir="auto" className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap text-sm leading-6">{mail.text}</p>

  </details>;
}
function Track({item,mail}:{item:Item;mail:Mail}){
  const {t}=useI18n();
  const [title,setTitle]=useState(item.title);
  const [due,setDue]=useState(localInput(item.due));
  const [state,setState]=useState("");
  async function save(){
    setState("busy");
    try{
      await createTask({title:stamp+t("memory."+item.kind)+" · "+title.trim(),emailId:mail.local?mail.id:undefined,
        notes:mail.subject+"\n"+item.first.quote+(item.next?"\n"+item.next.quote:""),
        dueAt:due?new Date(due).toISOString():undefined});
      setState("saved");window.dispatchEvent(new Event("zephyx:memory-saved"));
    }catch{setState("error");}
  }
  if(state==="saved") return <p role="status">✓ {t("email.taskCreated")}</p>;
  return <details><summary className="cursor-pointer py-2 font-medium text-primary">{t("email.createTask")}</summary>
    <label>{t("email.taskTitle")}<input className={field} value={title} maxLength={160} onChange={e=>setTitle(e.target.value)}/></label>
    <label>{t("email.taskDueAt")}<input className={field} type="datetime-local" value={due} onChange={e=>setDue(e.target.value)}/></label>
    <button type="button" className={button} disabled={!title.trim()||state==="busy"} onClick={()=>void save()}>{t("email.saveTask")}</button>
    {state==="error" && <p role="alert">{t("common.error")}</p>}
  </details>;
}
function Results({items,mails}:{items:Item[];mails:Mail[]}){
  const {t,locale}=useI18n();
  const [conflicts,setConflicts]=useState<Record<number,string[]>>({});
  const [calendarError,setCalendarError]=useState(false);
  const [copied,setCopied]=useState("");
  const pending=items.filter(i=>i.kind==="pending");
  const answered=items.filter(i=>i.kind==="answered").length;
  const total=pending.length+answered;
  const outgoing=pending.filter(i=>mails[i.first.index].role==="sent");
  const [draft,setDraft]=useState(t("memory.follow")+"\n"+outgoing.map((i,n)=>(n+1)+". "+i.title).join("\n"));
  useEffect(()=>{
    if(!items.some(i=>i.kind==="meeting"))return;
    let live=true;
    void listCalendarEvents().then(({events})=>{
      if(!live)return;
      const result:Record<number,string[]>={};
      items.forEach((item,n)=>{
        if(item.kind==="meeting")result[n]=events.filter(ev=>Date.parse(ev.startsAt)<Date.parse(item.end) &&
          Date.parse(ev.endsAt)>Date.parse(item.due)).map(ev=>ev.title);
      });
      setConflicts(result);
    }).catch(()=>{if(live)setCalendarError(true);});
    return ()=>{live=false;};
  },[items]);
  return <section className="space-y-3" aria-live="polite">
    {!items.length && <p>{t("provider.noResults")}</p>}
    {total>0 && <div className={card}><strong>{t("memory.answered")} · {answered}/{total} ({Math.round(100*answered/total)}%)</strong>
      <progress aria-label={t("memory.answered")} className="block w-full accent-violet-500" max={total} value={answered}/></div>}
    {items.map((item,n)=><article key={n} className={card}>
      <span className={"rounded-lg px-2 py-1 text-xs font-semibold "+(item.kind==="answered"?"bg-emerald-500/15":"bg-violet-500/15")}>{t("memory."+item.kind)}</span>
      <h3 dir="auto" className="font-semibold">{item.title}</h3>
      {item.due && <time dateTime={item.due} className="block text-sm">{new Date(item.due).toLocaleString(locale)}
        {item.end && " – "+new Date(item.end).toLocaleString(locale)}</time>}
      {conflicts[n]?.map((name,k)=><p key={k} className="rounded-lg bg-amber-500/15 p-2">⚠ {t("memory.conflict")} · <bdi>{name}</bdi></p>)}
      {item.kind==="meeting" && calendarError && <p>{t("navigation.calendar")} · {t("common.error")}</p>}
      {item.kind==="change" && item.next && <Comparison before={item.first.quote} after={item.next.quote}/>}
      {[item.first,item.next].map((c,k)=>c && <div key={k} className="space-y-1 text-sm">
        <blockquote className="border-s-2 border-primary ps-2" dir="auto">{c.quote}</blockquote>
        <Source mail={mails[c.index]}/></div>)}
      {item.kind!=="answered" && item.kind!=="fulfilled" && <Track item={item} mail={mails[item.first.index]}/>}
    </article>)}
    {!!outgoing.length && <div className={card}>
      <label>{t("memory.draft")}<textarea className={field} dir="auto" rows={5} value={draft} onChange={e=>{setDraft(e.target.value);setCopied("");}}/></label>
      <button type="button" className={button} onClick={async()=>{
        try{await navigator.clipboard.writeText(draft);setCopied("✓");}catch{setCopied(t("common.error"));}
      }}>{t("memory.copy")} {copied}</button>
    </div>}
  </section>;
}

function Workspace({seed}:{seed?:Mail}){
  const {locale,t}=useI18n();
  const [mails,setMails]=useState<Mail[]>(()=>seed?.text.trim()?[normalize(seed)]:[]);
  const [query,setQuery]=useState("");
  const [page,setPage]=useState(0);
  const [more,setMore]=useState(false);
  const [auto,setAuto]=useState(false);
  const [question,setQuestion]=useState("");
  const [hits,setHits]=useState<Mail[]|undefined>(()=>related(seed));
  const [items,setItems]=useState<Item[]>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const control=useRef<AbortController|null>(null);
  const result=useRef<HTMLDivElement>(null);
  useEffect(()=>()=>{control.current?.abort();},[]);
  useEffect(()=>{if(items)result.current?.scrollIntoView({block:"nearest"});},[items]);
  const size=mails.reduce((sum,m)=>sum+m.text.length,0);
  function toggle(mail:Mail){
    setItems(undefined);setError("");
    setMails(old=>old.some(m=>m.id===mail.id)?old.filter(m=>m.id!==mail.id):[...old,normalize(mail)]);
  }
  async function request(action:"search"|"review"|"rank",number=0){
    if(control.current)return;
    const c=new AbortController();
    control.current=c;setBusy(action);setError("");
    const payload=action==="search"?{query}:action==="rank"?{query:question,page:number}:{locale,question,offset:-new Date().getTimezoneOffset(),
      consentGranted:true,sources:mails.map(({text,date,role,files})=>({text,date,role,files}))};
    const init={method:"POST",signal:c.signal,body:JSON.stringify(payload)};
    try{
      if(action==="rank"){
        const data=await featureRequest<{rows:Mail[];more:boolean}>("/ai/memory/rank",init);
        if(c.signal.aborted)return;
        const rows=data.rows.map(m=>normalize({...m,local:true}));
        setPage(number);setMore(data.more);setAuto(true);setItems(undefined);setHits(rows);
        const n=Math.min(10,rows.length);
        setMails(rows.slice(0,n).map(m=>{
          const limit=Math.min(12000,Math.floor(24000/n));
          return {...m,text:m.text.slice(0,limit),clipped:m.clipped||m.text.length>limit};
        }));
      }else if(action==="search"){
        setAuto(false);
        setHits(undefined);
        const rows=await featureRequest<Mail[]>("/ai/memory/search",init);
        if(!c.signal.aborted)setHits(rows.map(m=>normalize({...m,local:true})));
      }else{
        setItems(undefined);
        const report=await featureRequest<Report>("/ai/memory/review",init);
        if(!c.signal.aborted){
          if(report.state==="READY")setItems(report.items);
          else setError(t("email.aiNotConfigured"));
        }
      }
    }catch{if(!c.signal.aborted)setError(t("common.error"));}
    finally{if(control.current===c){control.current=null;setBusy("");}}
  }
  return <div className="min-w-0 space-y-3 text-start text-sm [overflow-wrap:anywhere]">
    <fieldset disabled={!!busy} className="min-w-0 space-y-3">
      <legend className="pb-2 text-muted-foreground">{t("memory.scope")}</legend>
      <div className="flex gap-2">
        <input className={field} type="search" maxLength={120} value={query} placeholder={t("workspace.search")} aria-label={t("workspace.search")}
          onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void request("search");}}}
          onChange={e=>{setQuery(e.target.value);setHits(undefined);setAuto(false);}}/>
        <button type="button" className={button} onClick={()=>void request("search")}>{t("workspace.search")}</button>
      </div>
      {hits && <div className="max-h-56 overflow-auto rounded-xl border">
        {!hits.length && <p className="p-2">{t("provider.noResults")}</p>}
        {hits.map(m=>{
          const checked=mails.some(x=>x.id===m.id);
          return <label key={m.id} className="flex min-h-12 cursor-pointer items-center gap-3 border-b p-2">
            <input type="checkbox" checked={checked} disabled={!checked && mails.length>=10} onChange={()=>toggle(m)}/>
            <span className="min-w-0"><bdi className="block truncate">{m.subject||t("email.noSubject")}</bdi>
              <small>{m.provider} · <bdi>{m.sender}</bdi> · {m.date && new Date(m.date).toLocaleDateString(locale)}</small></span>
          </label>;
        })}
      </div>}
      <p className={size>24000?"font-bold text-destructive":"text-muted-foreground"}><bdi>{mails.length}/10 · {size}/24000</bdi></p>
      {mails.map(m=><div key={m.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-1">
        <div><Source mail={m}/>
          {warnings(m).missing && <p className="rounded-lg bg-amber-500/15 p-2">⚠ {t("memory.missing")}</p>}
          {warnings(m).sensitive && <p className="rounded-lg bg-amber-500/15 p-2">⚠ {t("memory.sensitive")}</p>}{m.clipped && <strong>{t("memory.partial")} · {m.text.length}</strong>}</div>
        <button type="button" className={button} aria-label={t("common.cancel")+" "+m.subject} onClick={()=>toggle(m)}>×</button>
      </div>)}
      <textarea rows={2} className={field} dir="auto" maxLength={500} value={question} aria-label={t("memory.ask")} placeholder={t("memory.ask")}
        onChange={e=>{setQuestion(e.target.value);setItems(undefined);if(auto){setAuto(false);setMails([]);setHits(undefined);}}}/>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={()=>void request("rank")}>{t("memory.rank")}</button>
        {auto && <>
          <button type="button" className={button} disabled={!page} onClick={()=>void request("rank",page-1)}>−</button>
          <bdi>{page+1}</bdi>
          <button type="button" className={button} disabled={!more} onClick={()=>void request("rank",page+1)}>＋</button>
        </>}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{t("memory.consent")}</p>
      <button type="button" className="min-h-11 w-full rounded-xl bg-primary px-3 font-semibold text-primary-foreground disabled:opacity-50"
        disabled={!mails.length || size>24000} onClick={()=>void request("review")}>{t("memory.review")}</button>
    </fieldset>
    {busy && <p role="status">{t("common.loading")} <button type="button" className={button} onClick={()=>{control.current?.abort();control.current=null;setBusy("");}}>{t("common.cancel")}</button></p>}
    {error && <p role="alert">{error}</p>}
    <div ref={result}>{items && <Results items={items} mails={mails}/>}</div>
  </div>;
}

export function MailMemory({read}:{read:()=>Mail}){
  const {t,locale}=useI18n();
  const {user}=useAuth();
  const [seed,setSeed]=useState<Mail>();
  useEffect(()=>{setSeed(undefined);},[user?.id]);
  return <Dialog open={!!seed} onOpenChange={v=>{if(!v)setSeed(undefined);}}>
    <button type="button" className="flex min-h-11 shrink-0 items-center gap-2 rounded-xl border px-3 text-sm font-medium"
      onClick={()=>setSeed(read())}><BrainCircuit className="size-4 text-violet-500"/>{t("memory.title")}</button>
    <DialogContent dir={isRtlLocale(locale)?"rtl":"ltr"} onKeyDown={e=>e.stopPropagation()}
      className="max-h-[88dvh] w-[94vw] overflow-y-auto p-4 pt-10">
      <DialogTitle>Zephyx Memory</DialogTitle><DialogDescription>{t("memory.title")}</DialogDescription>
      {seed && user && <Workspace key={user.id} seed={seed}/>}
    </DialogContent>
  </Dialog>;
}

function Board(){
  const {t,locale}=useI18n();
  const [tasks,setTasks]=useState<Array<Awaited<ReturnType<typeof listTasks>>["tasks"][number] & {notes?:string}>>([]);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  async function load(id?:string){
    setBusy(true);setError(false);
    try{
      if(id)await updateTask(id,{status:"completed"});
      const data=await listTasks();
      setTasks(data.tasks.filter(a=>a.status==="open" && a.title.startsWith(stamp))
        .sort((a,b)=>(a.dueAt||"z").localeCompare(b.dueAt||"z")));
    }catch{setError(true);}finally{setBusy(false);}
  }
  useEffect(()=>{
    const reload=()=>void load();
    reload();window.addEventListener("zephyx:memory-saved",reload);
    return ()=>window.removeEventListener("zephyx:memory-saved",reload);
  },[]);
  return <section className={card}>
    <div className="flex items-center justify-between"><Link href="/tasks" className="font-semibold">{t("tasks.title")} · {tasks.length}</Link>
      <button className={button} disabled={busy} onClick={()=>void load()}>{busy?t("common.loading"):"↻ "+t("tasks.title")}</button></div>
    {error && <p role="alert">{t("common.error")}</p>}
    {tasks.map(task=><div key={task.id} className="flex items-center justify-between gap-2 border-t pt-2 text-sm [overflow-wrap:anywhere]">
      <div><bdi>{task.title.slice(stamp.length)}</bdi>{task.notes && <details><summary>{t("provider.originalText")}</summary><p className="whitespace-pre-wrap" dir="auto">{task.notes}</p></details>}{task.dueAt && <time className={Date.parse(task.dueAt)<Date.now()?"block font-medium text-destructive":"block"}>{new Date(task.dueAt).toLocaleString(locale)}</time>}</div>
      <button className={button} disabled={busy} aria-label={t("tasks.completeAria",{title:task.title})} onClick={()=>void load(task.id)}>✓</button>
    </div>)}
  </section>;
}
export default function MemoryPage(){
  const {locale,t}=useI18n();
  const {user}=useAuth();
  return <main dir={isRtlLocale(locale)?"rtl":"ltr"} className="h-dvh overflow-y-auto bg-background p-4 pb-24 text-foreground">
    {user && <div key={user.id} className="mx-auto max-w-2xl space-y-4">
      <Link href="/" className="inline-block py-2 text-sm text-primary">{t("navigation.backToInbox")}</Link>
      <h1 className="flex items-center gap-2 text-2xl font-bold"><BrainCircuit className="text-violet-500"/>Zephyx Memory</h1>
      <MemoryCenter/><Board/><section className={card}><h2 className="font-semibold">{t("memory.title")}</h2><Workspace/></section>
    </div>}
  </main>;
}
