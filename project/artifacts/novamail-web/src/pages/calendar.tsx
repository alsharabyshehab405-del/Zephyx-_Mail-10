import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createCalendarEvent, featureRequest } from "@/lib/feature-api";
import { useI18n } from "@/hooks/use-i18n";
import { useAuth } from "@/hooks/use-auth";
import { isRtlLocale } from "@/lib/i18n-config";

type EventRow={id:string;title:string;startsAt:string;endsAt:string;location:string|null;provider?:string};
const pad=(n:number)=>String(n).padStart(2,"0");
const dateKey=(d:Date)=>d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
const local=(d:Date)=>dateKey(d)+"T"+pad(d.getHours())+":"+pad(d.getMinutes());
const shift=(d:Date,n:number)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
const blank={id:"",title:"",startsAt:"",endsAt:"",location:""};
const path="/productivity/calendar/events";

export default function Calendar() {
  const {t,locale}=useI18n();
  const {user}=useAuth();
  const [mode,view]=useState("month");
  const [date,pick]=useState(()=>shift(new Date(),0));
  const [edit,setEdit]=useState<typeof blank|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const month=new Date(date.getFullYear(),date.getMonth(),1);
  const first=mode==="month"?month:mode==="week"?shift(date,-date.getDay()):date;
  const end=mode==="month"?new Date(date.getFullYear(),date.getMonth()+1,1):shift(first,mode==="week"?7:1);
  const grid=mode==="month"?shift(first,-first.getDay()):first;
  const events=useQuery({queryKey:["zephyx-calendar",user?.id,dateKey(first),dateKey(end)],enabled:!!user,
    queryFn:()=>featureRequest<{events:EventRow[]}>(path+"?"+new URLSearchParams({from:first.toISOString(),to:new Date(+end-1).toISOString()}))});
  const rows=events.data?.events??[];
  const format=(d:Date)=>d.toLocaleDateString(locale,{month:"short",day:"numeric",year:"numeric"});
  const move=(n:number)=>pick(mode==="month"?new Date(date.getFullYear(),date.getMonth()+n,1):shift(date,n*(mode==="week"?7:1)));
  async function save(id?:string){
    if (busy || (id && !window.confirm(t("provider.confirmRemove"))))return;
    setBusy(true);setFailed(false);
    try{
      if(id) await featureRequest(path+"/"+encodeURIComponent(id),{method:"DELETE"});
      else if(edit){
        const start=new Date(edit.startsAt), finish=new Date(edit.endsAt);
        if(!(finish>start))throw new Error();
        const payload={title:edit.title.trim(),location:edit.location,startsAt:start.toISOString(),endsAt:finish.toISOString()};
        if(edit.id)await featureRequest("/productivity/organizer/events/"+encodeURIComponent(edit.id),{method:"PATCH",body:JSON.stringify(payload)});
        else await createCalendarEvent(payload);
        pick(shift(start,0));
      }
      setEdit(null);await events.refetch();
    }catch{setFailed(true)}finally{setBusy(false)}
  }
  return <main dir={isRtlLocale(locale)?"rtl":"ltr"} className="mx-auto h-dvh max-w-4xl space-y-4 overflow-y-auto p-4 pb-24">
    <Link href="/" className="inline-block py-2 text-sm text-primary">{t("navigation.backToInbox")}</Link>
    <header id="calendar-top" className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-bold">{t("calendar.title")}</h1>
      <Button disabled={!!edit||busy} onClick={()=>setEdit({...blank,startsAt:dateKey(date)+"T09:00",endsAt:dateKey(date)+"T10:00"})}>＋ {t("email.createEvent")}</Button>
    </header>
    {edit && <form className="grid gap-3 rounded-xl border bg-card p-4" onSubmit={e=>{e.preventDefault();void save()}}>
      <label>{t("email.eventTitle")}<Input required maxLength={150} value={edit.title} onChange={e=>setEdit({...edit,title:e.target.value})}/></label>
      <label>{t("provider.start")}<Input type="datetime-local" required value={edit.startsAt} onChange={e=>setEdit({...edit,startsAt:e.target.value})}/></label>
      <label>{t("provider.end")}<Input type="datetime-local" min={edit.startsAt} required value={edit.endsAt} onChange={e=>setEdit({...edit,endsAt:e.target.value})}/></label>
      <label>{t("email.eventLocation")}<Input maxLength={150} value={edit.location} onChange={e=>setEdit({...edit,location:e.target.value})}/></label>
      <Button disabled={busy||!edit.title.trim()||edit.endsAt<=edit.startsAt}>{t("common.save")}</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={()=>setEdit(null)}>{t("common.cancel")}</Button>
    </form>}
    {failed && <p role="alert">{t("common.error")}</p>}
    <div className="flex gap-2">{["day","week","month"].map(m=><Button key={m} className="flex-1" aria-pressed={mode===m} variant={mode===m?"default":"outline"} onClick={()=>view(m)}>{t("provider."+m)}</Button>)}</div>
    <div className="flex items-center justify-between gap-1">
      <Button variant="outline" aria-label={t("provider.back")} onClick={()=>move(-1)}>‹</Button>
      <strong className="text-center">{mode==="month"?month.toLocaleDateString(locale,{month:"long",year:"numeric"}):format(first)+(mode==="week"?" – "+format(shift(end,-1)):"")}</strong>
      <Button variant="outline" aria-label={t("provider.next")} onClick={()=>move(1)}>›</Button>
    </div>
    {mode!=="day" && <div className="grid grid-cols-7 gap-1 rounded-2xl border bg-card p-2">
      {Array.from({length:7},(_,i)=><span key={i} className="truncate text-center text-xs text-muted-foreground">{shift(grid,i).toLocaleDateString(locale,{weekday:"short"})}</span>)}
      {Array.from({length:mode==="week"?7:42},(_,i)=>{
        const day=shift(grid,i), selected=+day===+date;
        const count=rows.filter(e=>+new Date(e.startsAt)<+shift(day,1)&&+new Date(e.endsAt)>+day).length;
        return <button key={i} type="button" aria-label={format(day)} aria-pressed={selected} disabled={day<first||day>=end}
          onClick={()=>pick(day)} className={"grid min-h-11 place-items-center rounded-xl text-sm disabled:opacity-25 "+(selected?"bg-primary text-primary-foreground":"hover:bg-muted")}>
          {day.toLocaleDateString(locale,{day:"numeric"})}<span className="h-3 text-[10px]">{count && day>=first && day<end?"● "+count:""}</span>
        </button>;
      })}
    </div>}
    <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">{format(date)}</h2><Button variant="ghost" onClick={()=>pick(shift(new Date(),0))}>{t("provider.today")}</Button></div>
    {events.isLoading?t("common.loading"):events.isError?<Button onClick={()=>void events.refetch()}>{t("common.retry")}</Button>:!rows.length?t("calendar.empty"):null}
    {[...rows].sort((a,b)=>Number(dateKey(new Date(b.startsAt))===dateKey(date))-Number(dateKey(new Date(a.startsAt))===dateKey(date))).map(row=>
      <article key={row.id} className="rounded-xl border border-s-4 border-s-primary bg-card p-3">
        <h3 dir="auto" className="font-semibold">{row.title}</h3>
        <p className="text-sm text-muted-foreground">{new Date(row.startsAt).toLocaleString(locale)} – {new Date(row.endsAt).toLocaleString(locale)}</p>
        <p dir="auto">{row.location}</p>
        {row.provider==="local" && <div className="flex gap-2">
          <Button variant="ghost" disabled={busy||!!edit} onClick={()=>{setEdit({id:row.id,title:row.title,location:row.location??"",startsAt:local(new Date(row.startsAt)),endsAt:local(new Date(row.endsAt))});document.getElementById("calendar-top")?.scrollIntoView()}}>{t("provider.edit")}</Button>
          <Button variant="ghost" disabled={busy||!!edit} onClick={()=>void save(row.id)}>{t("provider.deleteItem")}</Button>
        </div>}
      </article>)}
  </main>;
}
