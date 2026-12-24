import {useState,useEffect,useRef,useCallback} from "react";
import {Link} from "wouter";
import {useAuth} from "@/hooks/use-auth";
import {useI18n} from "@/hooks/use-i18n";
import {featureRequest} from "@/lib/feature-api";
import {changeRatio} from "@/lib/memory-values";

type Late={id:string;subject:string;sent:string};
type Entry={id:string;subject:string;kind:string;title:string;due:string|null;done:boolean;quote:string;proof?:string};
type Pref={enabled:boolean;preflight:boolean;hours:number;last_error?:boolean;last_run?:string};
type Data={settings?:Pref;items:Entry[];late:Late[];configured:boolean};
const initial:Pref={enabled:false,preflight:false,hours:0};
const btn="min-h-11 rounded-xl border px-3 text-sm disabled:opacity-50";
const box="min-w-0 space-y-3 rounded-2xl border bg-card p-3 text-sm [overflow-wrap:anywhere]";
function call<T>(action:string,payload:unknown={},signal?:AbortSignal){
  return featureRequest<T>("/ai/memory/"+action,{method:"POST",body:JSON.stringify(payload),signal});
}

export function Comparison({before,after}:{before:string;after:string}){
  const {t,locale}=useI18n();
  const ratio=changeRatio(before,after);
  return <table className="w-full table-fixed border-collapse text-start text-sm [overflow-wrap:anywhere]">
    <thead><tr>{["before","after","change"].map(k=><th key={k} className="border p-1">{t("memory."+k)}</th>)}</tr></thead>
    <tbody><tr><td className="border p-2" dir="auto">{before}</td><td className="border p-2" dir="auto">{after}</td>
      <td className="border p-1 text-center font-bold"><bdi>{ratio===null?"—":new Intl.NumberFormat(locale,{style:"percent",maximumFractionDigits:2,signDisplay:"exceptZero"}).format(ratio)}</bdi></td></tr></tbody>
  </table>;
}

export function MemoryAlerts(){
  const {user}=useAuth();
  const {t}=useI18n();
  const userId=user?.id;
  const [owner,setOwner]=useState("");
  const [count,setCount]=useState(0);
  useEffect(()=>{
    if(!userId)return;
    let live=true;
    const poll=()=>{
      if(document.hidden||!navigator.onLine)return;
      void call<{late:Late[]}>("alerts").then(data=>{
        if(live){setOwner(userId);setCount(data.late.length);}
      }).catch(()=>{if(live)setCount(0);});
    };
    poll();
    const timer=setInterval(poll,90000);
    document.addEventListener("visibilitychange",poll);
    window.addEventListener("zephyx:late",poll);
    return ()=>{live=false;clearInterval(timer);document.removeEventListener("visibilitychange",poll);window.removeEventListener("zephyx:late",poll);};
  },[userId]);
  return user && user.id===owner && count>0?<Link href="/memory" className="block bg-amber-500/15 px-2 py-1 text-center text-sm">
    {t("memory.late")} · {count}</Link>:null;
}

export function MemoryCenter(){
  const {t,locale}=useI18n();
  const [pref,setPref]=useState(initial);
  const [data,setData]=useState<Data>();
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(true);
  const [filter,setFilter]=useState("");
  const lock=useRef(false);
  const refresh=useCallback(async (action="dashboard",payload:unknown={},reset=false)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError(false);
    try{
      const current=await call<Data>(action,payload);
      setData(current);
      if(reset)setPref(current.settings??initial);
      if(action!=="dashboard")window.dispatchEvent(new Event("zephyx:late"));
    }catch{setError(true);}finally{lock.current=false;setBusy(false);}
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    lock.current=true;
    void call<Data>("dashboard",{},controller.signal).then(current=>{
      if(controller.signal.aborted)return;
      setData(current);
      setPref(current.settings??initial);
    }).catch(()=>{
      if(!controller.signal.aborted)setError(true);
    }).finally(()=>{
      if(!controller.signal.aborted){lock.current=false;setBusy(false);}
    });
    const timer=setInterval(()=>{if(!document.hidden && navigator.onLine)void refresh();},60000);
    return ()=>{controller.abort();clearInterval(timer);};
  },[refresh]);
  const save=()=>{
    if((pref.enabled||pref.preflight)&&!window.confirm(t("memory.disclosure")))return;
    void refresh("settings",{...pref,locale,offset:-new Date().getTimezoneOffset(),consentGranted:pref.enabled||pref.preflight},true);
  };
  return <section className={box}>
    <details open={!data?.settings}>
      <summary className="cursor-pointer font-semibold">{t("memory.auto")} · {data?.settings?.enabled?"✓":"—"}</summary>
      <fieldset disabled={busy||!data} className="mt-3 grid min-w-0 gap-3">
        <p className="text-xs leading-5">{t("memory.disclosure")}</p>
        {(["enabled","preflight"] as const).map(k=><label key={k} className="flex items-center gap-2">
          <input type="checkbox" checked={pref[k]} onChange={e=>setPref({...pref,[k]:e.target.checked})}/>
          {t(k==="enabled"?"memory.auto":"memory.preflight")}</label>)}
        <label>{t("memory.wait")} <select className={btn+" bg-background"} value={pref.hours} onChange={e=>setPref({...pref,hours:Number(e.target.value)})}>
          {[0,24,48,72,168].map(h=><option key={h} value={h}>{h||"—"}</option>)}</select></label>
        <div className="flex flex-wrap gap-2"><button className={btn+" bg-primary text-primary-foreground"} onClick={save}>{t("common.save")}</button>
          <button className={btn} onClick={()=>{if(window.confirm(t("memory.forget")))void refresh("forget",{},true);}}>{t("memory.forget")}</button></div>
      </fieldset>
    </details>
    {error && <p role="alert">{t("common.error")} <button className={btn} onClick={()=>void refresh("dashboard",{},true)}>{t("common.retry")}</button></p>}
    {data && !data.configured && <p>{t("email.aiNotConfigured")}</p>}
    {data?.settings?.last_run && <p className="text-xs text-muted-foreground">{t("memory.auto")} · {new Date(data.settings.last_run).toLocaleString(locale)} {data.settings.last_error && t("provider.failed")}</p>}
    {!!data?.late.length && <h2 className="font-semibold">{t("memory.late")}</h2>}
    {data?.late.map(row=><div key={row.id} className="flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 p-2">
      <div><bdi>{row.subject||t("email.noSubject")}</bdi><time className="block">{new Date(row.sent).toLocaleString(locale)}</time></div>
      <button disabled={busy} className={btn} onClick={()=>void refresh("dismiss",{id:row.id})}>{t("provider.close")}</button>
    </div>)}
    {!!data?.items.length && <select className={btn+" bg-background"} aria-label={t("memory.title")} value={filter} onChange={e=>setFilter(e.target.value)}>
      <option value="">{t("memory.title")} · {data.items.length}</option>
      {["mine","theirs","pending","change","fulfilled"].map(k=><option key={k} value={k}>{t("memory."+k)}</option>)}
    </select>}
    <div className="max-h-[55dvh] space-y-2 overflow-auto">
      {data?.items.filter(m=>!filter||(filter==="fulfilled"?m.done:m.kind===filter&&!m.done)).map(m=><article key={m.id} className="space-y-2 border-t py-3">
        <p className="text-xs text-muted-foreground"><bdi>{m.subject}</bdi> · {t("memory."+m.kind)}</p>
        <p dir="auto" className="font-medium">{m.title}</p>
        {m.due && <time>{new Date(m.due).toLocaleString(locale)}</time>}
        {m.kind==="change" && m.proof?<Comparison before={m.quote} after={m.proof}/>:<>
          <blockquote className="border-s-2 ps-2" dir="auto">{m.quote}</blockquote>
          {m.proof && <blockquote className="border-s-2 border-primary ps-2" dir="auto">{m.proof}</blockquote>}
        </>}
        <label className="flex min-h-10 items-center gap-2"><input type="checkbox" disabled={busy} checked={m.done}
          onChange={()=>void refresh("mark",{id:m.id,done:!m.done})}/>{t("memory.fulfilled")}</label>
      </article>)}
    </div>
  </section>;
}
