import { BillingPlans } from "./billing-plans";
import { units } from "./currency-units";
import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { featureRequest } from "@/lib/feature-api";

type Status = "open" | "paid" | "void";
type Invoice = {id:string; termMonths:number; start:string|null; due:string|null; endExclusive:string|null; settledAt:string|null; email?:string; description:string; amountMinor:number; currency:string; createdAt:string; status:Status};
const path = "/billing/invoices";
const field = "w-full rounded-md border bg-background px-3 py-2";
const button = "rounded-md border px-3 py-2 disabled:opacity-50";

export default function Billing() {
  const cache=useQueryClient();
  const {user} = useAuth();
  const {locale} = useI18n();
  const ar = locale === "ar";
  const tr = (a:string,e:string) => ar ? a : e;
  const admin = user?.role === "admin";
  const url = admin ? path+"/admin" : path;
  const list = useQuery({queryKey:["billing-invoices",user?.id,admin], queryFn:()=>featureRequest<Invoice[]>(url),enabled:!!user});
  const [term,setTerm]=useState(0);
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("all");
  const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
  const [printId,setPrintId]=useState("");
  const printInvoice=(id:string)=>{
    setPrintId(id);
    requestAnimationFrame(()=>requestAnimationFrame(()=>window.print()));
  };
  const [currency,setCurrency]=useState("USD");
  const digits=units[currency] ?? 2;
  const step=10 ** -digits;
  const names=new Intl.DisplayNames([locale],{type:"currency"});
  const [busy,setBusy]=useState(false);
  async function pay(id:string) {
    setBusy(true);
    setError("");
    try {
      const session = await featureRequest<{url:string}>("/payments/checkout", {
        method:"POST", body:JSON.stringify({invoiceId:id})
      });
      window.location.assign(session.url);
    } catch {
      setError(tr("تعذّر فتح صفحة الدفع. حدّث الفاتورة وحاول مجددًا.","Could not open Checkout. Refresh and retry."));
      setBusy(false);
    }
  }
  const [error,setError]=useState("");
  const request = useRef({key:"",id:""});
  const statuses:Record<Status,string> = {open:tr("بانتظار الدفع","Awaiting payment"),paid:tr("مدفوعة","Paid"),void:tr("ملغاة","Void")};
  async function issue(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const amount=String(data.get("amount")).trim();
    const [whole,fraction=""]=amount.split(".");
    const amountMinor=Number(whole + fraction.padEnd(digits,"0"));
    if (!/^\d+(\.\d+)?$/.test(amount) || fraction.length>digits ||
        !Number.isSafeInteger(amountMinor) || amountMinor<1 || amountMinor>2147483647) {
      setError(tr(`تحقق من المبلغ. عدد المنازل العشرية المسموح بها لعملة ${currency} هو ${digits}.`,
        `Check the amount. ${currency} supports up to ${digits} decimal places.`));return;
    }
    const payload={termMonths:term,start:term?data.get("start"):null,due:data.get("due")||null,email:data.get("email"),description:data.get("description"),currency:data.get("currency"),amountMinor};
    const key=JSON.stringify(payload);
    if(request.current.key!==key) request.current={key,id:crypto.randomUUID()};
    setBusy(true);setError("");
    try {
      await featureRequest(url,{method:"POST",body:JSON.stringify({...payload,id:request.current.id})});
      request.current={key:"",id:""};form.reset();setCurrency("USD");setTerm(0);await Promise.all([list.refetch(),cache.invalidateQueries({queryKey:["invoice-summary"]}),cache.invalidateQueries({queryKey:["plan-periods"]})]);
    } catch(err) {
      setError(err instanceof Error && err.message==="CUSTOMER_NOT_FOUND" ? tr("لا يوجد حساب بهذا البريد.","No account uses this email.") : tr("تعذر تأكيد إصدار الفاتورة. أعد المحاولة.","Could not confirm invoice creation. Retry."));
    } finally {setBusy(false);}
  }
  async function close(row:Invoice,status:"paid"|"void") {
    if(!window.confirm(status==="paid" ? tr("هل تحققت من وصول المبلغ؟","Have you verified receipt of payment?") : tr("هل تريد إلغاء الفاتورة؟","Void this invoice?"))) return;
    setBusy(true);setError("");
    try {await featureRequest(url+"/"+row.id,{method:"PATCH",body:JSON.stringify({status})});}
    catch {setError(tr("تعذر تغيير الحالة. تحقق من أحدث حالة للفاتورة.","Update failed. Check the latest invoice status."));}
    finally {await Promise.all([list.refetch(),cache.invalidateQueries({queryKey:["invoice-summary"]}),cache.invalidateQueries({queryKey:["plan-periods"]})]);setBusy(false);}
  }
  const visible=(list.data??[]).filter(row=>(filter==="all" || row.status===filter) &&
    [row.id,row.email,row.description].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <main className="mx-auto max-w-3xl space-y-6 p-5" dir={ar?"rtl":"ltr"}>
    <style>{`@media print {
      body * { visibility:hidden; }
      [data-print-invoice="yes"], [data-print-invoice="yes"] * { visibility:visible; }
      [data-print-invoice="yes"] { position:absolute; inset:0 auto auto 0; width:100%; color:black; background:white; padding:2rem; }
      [data-print-invoice="yes"] button { display:none; }
      main > :not(section), section > :not([data-print-invoice="yes"]) { display:none; }
    }`}</style>
    <Link href="/" className="text-sm underline">{tr("العودة للبريد","Back to mail")}</Link>
    <h1 className="text-3xl font-semibold">{tr("الفوترة","Billing")}</h1>
    {user && <BillingPlans admin={admin} userId={user.id} ar={ar} onChange={()=>list.refetch()}/>}
    {admin && <form onSubmit={issue} className="grid gap-3 rounded-xl border p-4">
      <h2 className="font-semibold">{tr("إصدار فاتورة","Issue an invoice")}</h2>
      <label>{tr("بريد العميل المسجّل","Customer account email")}<input className={field} required name="email" type="email"/></label>
      <label>{tr("نوع الفاتورة","Invoice type")}<select className={field} value={term} onChange={e=>setTerm(Number(e.target.value))}>
        <option value={0}>{tr("خدمة مرة واحدة","One-time service")}</option>
        <option value={1}>{tr("اشتراك شهري","Monthly subscription")}</option>
        <option value={12}>{tr("اشتراك سنوي","Annual subscription")}</option>
      </select></label>
      {term>0 && <label>{tr("بداية فترة الاشتراك","Subscription start")}<input type="date" name="start" required className={field}/></label>}
      <label>{tr("تاريخ الاستحقاق (اختياري)","Due date (optional)")}<input name="due" type="date" className={field}/></label>
      <label>{tr("الخدمة","Service")}<input className={field} required maxLength={300} name="description"/></label>
      <div className="grid grid-cols-2 gap-3">
      <label>{tr("المبلغ","Amount")}<input className={field} required name="amount" type="number" min={step} max={2147483647 / 10**digits} step={step}/></label>
      <label>{tr("العملة","Currency")}<select className={field} name="currency" value={currency} onChange={event=>setCurrency(event.target.value)}>{Object.keys(units).map(c=><option key={c} value={c}>{c} · {names.of(c) ?? c}</option>)}</select></label></div>
      <button className={button} disabled={busy}>{tr("إصدار الفاتورة","Issue invoice")}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    <section className="space-y-3"><h2 className="text-xl font-semibold">{admin?tr("فواتير العملاء","Customer invoices"):tr("فواتيري","My invoices")}</h2>
    <input className={field} aria-label={tr("بحث","Search")} placeholder={tr("ابحث بالبريد أو الخدمة أو رقم الفاتورة","Search email, service or invoice number")} value={search} onChange={e=>setSearch(e.target.value)}/>
    <select className={field} aria-label={tr("حالة الفاتورة","Invoice status")} value={filter} onChange={e=>setFilter(e.target.value)}>
      <option value="all">{tr("كل الحالات","All statuses")}</option>
      {Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select>
    {list.isLoading && <p>{tr("جارٍ التحميل…","Loading…")}</p>}
    {list.isError && <button className={button} onClick={()=>void list.refetch()}>{tr("تعذر التحميل. أعد المحاولة","Could not load invoices. Retry")}</button>}
    {list.data?.length===0 && <p>{tr("لا توجد فواتير بعد.","No invoices yet.")}</p>}
    {Boolean(list.data?.length) && !visible.length && <p>{tr("لا توجد نتائج مطابقة.","No matching invoices.")}</p>}
    {visible.map(row=><article data-print-invoice={printId===row.id?"yes":"no"} className="space-y-2 rounded-xl border p-4" key={row.id}>
      <div className="flex flex-wrap justify-between gap-2"><strong>{row.description}</strong><span>{statuses[row.status]}</span></div>
      <p>{new Intl.NumberFormat(locale,{style:"currency",currency:row.currency,minimumFractionDigits:units[row.currency] ?? 2,maximumFractionDigits:units[row.currency] ?? 2}).format(row.amountMinor / 10**(units[row.currency] ?? 2))}</p>
      <p className="text-sm">{row.email} {new Date(row.createdAt).toLocaleDateString(locale)}</p>
      <p>{row.termMonths===1?tr("اشتراك شهري","Monthly subscription"):row.termMonths===12?tr("اشتراك سنوي","Annual subscription"):tr("خدمة مرة واحدة","One-time service")}</p>
      {row.start && <p>{tr("بداية الاشتراك","Starts")} {row.start} · {tr("التجديد في","Renewal date")} {row.endExclusive}</p>}
      {row.due && <p>{tr("تاريخ الاستحقاق","Due date")} {row.due} {row.status==="open" && row.due<today && tr("· متأخرة","· Overdue")}</p>}
      {row.settledAt && <p>{tr("تاريخ التسوية","Settlement date")} {new Date(row.settledAt).toLocaleDateString(locale)}</p>}
      <p>Zephyx Mail · {tr("رقم الفاتورة","Invoice number")}</p>
      <button className={button} onClick={()=>printInvoice(row.id)}>{tr("طباعة / حفظ PDF","Print / Save PDF")}</button>
      {row.status==="open" && (!admin || row.email===user?.email) &&
        <button type="button" className={button} disabled={busy} onClick={()=>void pay(row.id)}>
          {tr("ادفع الآن","Pay now")}
        </button>}
      <small dir="ltr">{row.id}</small>
      {admin && row.status==="open" && <div className="flex gap-2">
        <button className={button} disabled={busy} onClick={()=>void close(row,"paid")}>{tr("تأكيد استلام المبلغ","Record payment")}</button>
        <button className={button} disabled={busy} onClick={()=>void close(row,"void")}>{tr("إلغاء الفاتورة","Void invoice")}</button>
      </div>}
    </article>)}</section>
  </main>;
}
