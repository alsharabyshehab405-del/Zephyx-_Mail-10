import {useState, type FormEvent} from "react";
import {useQuery} from "@tanstack/react-query";
import {featureRequest} from "@/lib/feature-api";
import {units} from "./currency-units";

type Plan={id:string;name:string;months:number;currency:string;amountMinor:number};
type Period={id:string;description:string;phase:string;start:string|null;finish:string|null};
type Summary={currency:string;status:string;total:string;count:string};
const path="/billing/invoices/plans";
const control="rounded-md border bg-background px-3 py-2";
export function BillingPlans({admin,userId,ar,onChange}:{admin:boolean;userId:string;ar:boolean;onChange:()=>Promise<unknown>}) {
  const t=(a:string,e:string)=>ar?a:e;
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [currency,setCurrency]=useState("USD");
  const plans=useQuery({queryKey:["plans",userId],queryFn:()=>featureRequest<Plan[]>(path)});
  const mine=useQuery({queryKey:["plan-periods",userId],queryFn:()=>featureRequest<Period[]>(path+"/mine")});
  const report=useQuery({queryKey:["invoice-summary",userId,admin],enabled:admin,queryFn:()=>featureRequest<Summary[]>(path+"/report")});
  const recurring=useQuery({queryKey:["billing-recurring",userId],
    queryFn:()=>featureRequest<{state:string|null;manage:boolean}>("/payments/recurring"),
    refetchInterval:query=>query.state.data?.state==="pending"?10000:false});
  const enrolled=Boolean(recurring.data?.state && recurring.data.state!=="pending");
  async function openCheckout(route:string,planId?:string){
    await run(async()=>{
      const result=await featureRequest<{url:string}>(route,{method:"POST",body:JSON.stringify({planId})});
      window.location.assign(result.url);
    });
  }
  const phases:Record<string,string>={pending:t("بانتظار الدفع","Awaiting payment"),active:t("نشط","Active"),scheduled:t("مجدول","Scheduled"),expired:t("منتهٍ","Expired"),paid:t("مدفوعة","Paid"),open:t("مفتوحة","Open"),void:t("ملغاة","Void")};
  function money(raw:string,code:string){
    const digits=units[code]??2;
    const n=raw.padStart(digits+1,"0");
    return (digits?n.slice(0,-digits)+"."+n.slice(-digits):n)+" "+code;
  }
  async function run(action:()=>Promise<void>){
    setBusy(true);setError("");
    try{await action();await Promise.all([plans.refetch(),mine.refetch(),onChange(),...(admin?[report.refetch()]:[])]);}
    catch{setError(t("تعذرت العملية. حدّث القائمة وتحقق من وجود طلب مفتوح.","Action failed. Refresh and check for a pending order."));}
    finally{setBusy(false);}
  }
  function exportReport(){
    const lines=[["Currency","Status","Invoices","Amount"],...(report.data??[]).map(r=>[r.currency,r.status,r.count,money(r.total,r.currency).split(" ")[0]??"0"])];
    const file=new Blob([lines.map(row=>row.join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(file);
    const link=document.createElement("a");
    link.href=url;link.download="zephyx-invoice-summary.csv";link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget, data=new FormData(form);
    const digits=units[currency]??2;
    const text=String(data.get("price")).trim();
    const [whole,frac=""]=text.split(".");
    const amount=Number(whole+frac.padEnd(digits,"0"));
    if(!/^\d+(\.\d+)?$/.test(text)||frac.length>digits||!Number.isSafeInteger(amount)||amount<1||amount>2147483647){setError(t("تحقق من السعر ودقة العملة.","Check price and currency precision."));return;}
    void run(async()=>{await featureRequest(path,{method:"POST",body:JSON.stringify({id:crypto.randomUUID(),name:data.get("name"),currency,amountMinor:amount,months:Number(data.get("months"))})});form.reset();setCurrency("USD");});
  }
  return <section className="space-y-4 rounded-xl border p-4 print:hidden">
    <h2 className="text-xl font-semibold">{t("الباقات واشتراكي","Plans and membership")}</h2>
    {admin&&<form className="grid gap-2" onSubmit={create}>
      <label>{t("اسم الباقة","Plan name")} <input className={control} name="name" required maxLength={120}/></label>
      <label>{t("السعر","Price")} <input className={control} name="price" required inputMode="decimal"/></label>
      <label>{t("العملة","Currency")} <select className={control} value={currency} onChange={e=>setCurrency(e.target.value)}>{Object.keys(units).map(c=><option key={c}>{c}</option>)}</select></label>
      <label>{t("مدة الباقة","Term")} <select name="months" className={control}><option value="1">{t("شهري","Monthly")}</option><option value="12">{t("سنوي","Annual")}</option></select></label>
      <button className={control} disabled={busy}>{t("نشر الباقة","Publish plan")}</button>
    </form>}
    {plans.data?.length===0&&<p>{t("لا توجد باقات منشورة.","No published plans.")}</p>}
    {recurring.data?.manage&&<div>
      <button className={control} disabled={busy} onClick={()=>void openCheckout("/payments/portal")}>
        {t("إدارة الاشتراك ووسيلة الدفع","Manage subscription and payment method")}</button>
      {["past_due","unpaid","incomplete"].includes(recurring.data.state??"")&&
        <p>{t("تعذّر تأكيد الدفعة. راجع وسيلة الدفع.","Payment needs attention. Review your payment method.")}</p>}
      {recurring.data.state==="ending"&&<p>{t("سينتهي الاشتراك بنهاية الفترة المدفوعة.","Subscription ends after the paid period.")}</p>}
    </div>}
    {recurring.data?.state==="pending"&&<button className={control} disabled={busy} onClick={()=>void run(async()=>{
      await featureRequest("/payments/recurring/pending",{method:"DELETE"});await recurring.refetch();
    })}>{t("إلغاء طلب التجديد التلقائي المعلّق","Cancel pending automatic checkout")}</button>}
    {plans.data?.map(p=><div key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
      <strong>{p.name}</strong><bdi>{money(String(p.amountMinor),p.currency)}</bdi>
      <span>{p.months===1?t("شهري","Monthly"):t("سنوي","Annual")}</span>
      <button className={control} disabled={busy||enrolled} onClick={()=>void openCheckout("/payments/recurring",p.id)}>
        {t("اشتراك بتجديد تلقائي","Subscribe with automatic renewal")}</button>
      <button className={control} disabled={busy||Boolean(recurring.data?.state)} onClick={()=>void run(async()=>{
        await featureRequest(path+"/"+p.id+"/order",{method:"POST",body:JSON.stringify({id:crypto.randomUUID()})});
      })}>{t("دفع يدوي لفترة واحدة","Pay manually for one term")}</button>
      {admin&&<button disabled={busy} onClick={()=>{if(window.confirm(t("إيقاف عرض هذه الباقة؟","Archive this plan?")))void run(async()=>{await featureRequest(path+"/"+p.id+"/archive",{method:"PATCH"});});}}>{t("أرشفة","Archive")}</button>}
    </div>)}
    {mine.data?.map(p=><p key={p.id}>{p.description} · {phases[p.phase]} {p.start&&<bdi>{p.start} → {p.finish}</bdi>}</p>)}
    {admin&&!!report.data?.length&&<details><summary>{t("تقرير الفواتير حسب العملة","Invoice totals by currency")}</summary>
      <button className={control} onClick={exportReport}>{t("تنزيل CSV","Export CSV")}</button>
      {report.data.map(r=><p key={r.currency+r.status}>{phases[r.status]} ({r.count}) · <bdi>{money(r.total,r.currency)}</bdi></p>)}</details>}
    {(error||plans.isError||mine.isError||report.isError)&&<p role="alert">{error||t("تعذّر تحميل بيانات الباقات.","Could not load plan data.")}</p>}
  </section>;
}
