import { featureRequest, listCalendarEvents } from "@/lib/feature-api";

export type Mail={thread?:unknown;id:string;text:string;subject:string;date?:string;sender?:string;provider?:string;
  role:"received"|"sent"|"draft"|"unknown";files?:boolean;clipped?:boolean;local?:boolean};
type Citation={index:number;quote:string};
export type Item={kind:"pending"|"answered"|"mine"|"theirs"|"risk"|"change"|"answer"|"meeting"|"fulfilled";
  title:string;first:Citation;next:Citation|null;due:string;end:string};
export type Report={items:Item[];state:string};
export function warnings(mail:Mail){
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

