import { useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { featureRequest } from "@/lib/feature-api";

type Status = "open" | "paid" | "void";
type Invoice = {id:string; email?:string; description:string; amountMinor:number; currency:string; createdAt:string; status:Status};
const path = "/billing/invoices";
const field = "w-full rounded-md border bg-background px-3 py-2";
const button = "rounded-md border px-3 py-2 disabled:opacity-50";

export default function Billing() {
  const {user} = useAuth();
  const {locale} = useI18n();
  const ar = locale === "ar";
  const tr = (a:string,e:string) => ar ? a : e;
  const admin = user?.role === "admin";
  const url = admin ? path+"/admin" : path;
  const list = useQuery({queryKey:["billing-invoices",user?.id,admin], queryFn:()=>featureRequest<Invoice[]>(url),enabled:!!user});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const request = useRef({key:"",id:""});
  const statuses:Record<Status,string> = {open:tr("بانتظار الدفع","Awaiting payment"),paid:tr("مدفوعة","Paid"),void:tr("ملغاة","Void")};
  async function issue(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const amount=String(data.get("amount")).trim();
    const [whole,fraction=""]=amount.split(".");
    const amountMinor=Number(whole)*100+Number(fraction.padEnd(2,"0"));
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || amountMinor<=0 || amountMinor>2147483647) {
      setError(tr("أدخل مبلغًا موجبًا بدقة منزلتين كحد أقصى.","Enter a positive amount with at most two decimal places."));return;
    }
    const payload={email:data.get("email"),description:data.get("description"),currency:data.get("currency"),amountMinor};
    const key=JSON.stringify(payload);
    if(request.current.key!==key) request.current={key,id:crypto.randomUUID()};
    setBusy(true);setError("");
    try {
      await featureRequest(url,{method:"POST",body:JSON.stringify({...payload,id:request.current.id})});
      request.current={key:"",id:""};form.reset();await list.refetch();
    } catch(err) {
      setError(err instanceof Error && err.message==="CUSTOMER_NOT_FOUND" ? tr("لا يوجد حساب بهذا البريد.","No account uses this email.") : tr("تعذر تأكيد إصدار الفاتورة. أعد المحاولة.","Could not confirm invoice creation. Retry."));
    } finally {setBusy(false);}
  }
  async function close(row:Invoice,status:"paid"|"void") {
    if(!window.confirm(status==="paid" ? tr("هل تحققت من وصول المبلغ؟","Have you verified receipt of payment?") : tr("هل تريد إلغاء الفاتورة؟","Void this invoice?"))) return;
    setBusy(true);setError("");
    try {await featureRequest(url+"/"+row.id,{method:"PATCH",body:JSON.stringify({status})});}
    catch {setError(tr("تعذر تغيير الحالة. تحقق من أحدث حالة للفاتورة.","Update failed. Check the latest invoice status."));}
    finally {await list.refetch();setBusy(false);}
  }
  return <main className="mx-auto max-w-3xl space-y-6 p-5" dir={ar?"rtl":"ltr"}>
    <Link href="/" className="text-sm underline">{tr("العودة للبريد","Back to mail")}</Link>
    <h1 className="text-3xl font-semibold">{tr("الفوترة","Billing")}</h1>
    {admin && <form onSubmit={issue} className="grid gap-3 rounded-xl border p-4">
      <h2 className="font-semibold">{tr("إصدار فاتورة","Issue an invoice")}</h2>
      <label>{tr("بريد العميل المسجّل","Customer account email")}<input className={field} required name="email" type="email"/></label>
      <label>{tr("الخدمة","Service")}<input className={field} required maxLength={300} name="description"/></label>
      <div className="grid grid-cols-2 gap-3">
      <label>{tr("المبلغ","Amount")}<input className={field} required name="amount" type="number" min="0.01" max="21474836.47" step="0.01"/></label>
      <label>{tr("العملة","Currency")}<select className={field} name="currency">{["USD","SAR","YER"].map(c=><option key={c}>{c}</option>)}</select></label></div>
      <button className={button} disabled={busy}>{tr("إصدار الفاتورة","Issue invoice")}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    <section className="space-y-3"><h2 className="text-xl font-semibold">{admin?tr("فواتير العملاء","Customer invoices"):tr("فواتيري","My invoices")}</h2>
    {list.isLoading && <p>{tr("جارٍ التحميل…","Loading…")}</p>}
    {list.isError && <button className={button} onClick={()=>void list.refetch()}>{tr("تعذر التحميل. أعد المحاولة","Could not load invoices. Retry")}</button>}
    {list.data?.length===0 && <p>{tr("لا توجد فواتير بعد.","No invoices yet.")}</p>}
    {list.data?.map(row=><article className="space-y-2 rounded-xl border p-4" key={row.id}>
      <div className="flex flex-wrap justify-between gap-2"><strong>{row.description}</strong><span>{statuses[row.status]}</span></div>
      <p>{new Intl.NumberFormat(locale,{style:"currency",currency:row.currency}).format(row.amountMinor/100)}</p>
      <p className="text-sm">{row.email} {new Date(row.createdAt).toLocaleDateString(locale)}</p>
      <small dir="ltr">{row.id}</small>
      {admin && row.status==="open" && <div className="flex gap-2">
        <button className={button} disabled={busy} onClick={()=>void close(row,"paid")}>{tr("تأكيد استلام المبلغ","Record payment")}</button>
        <button className={button} disabled={busy} onClick={()=>void close(row,"void")}>{tr("إلغاء الفاتورة","Void invoice")}</button>
      </div>}
    </article>)}</section>
  </main>;
}
