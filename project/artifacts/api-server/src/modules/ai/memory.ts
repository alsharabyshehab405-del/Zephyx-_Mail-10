import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, emailsTable as mail } from "@workspace/db";
import { generateText } from "./ai.service.js";
import { instruction, parseMemory, prepareMemory } from "./memory-core.js";

export async function findMemory(userId:string,query:unknown) {
  if(typeof query!=="string" || query.length>120) throw Object.assign(new Error("Invalid search"),{statusCode:400});
  const q=query.trim();
  const date=sql<Date>`coalesce(${mail.sentAt}, ${mail.createdAt})`;
  return db.select({id:mail.id,subject:mail.subject,sender:mail.fromEmail,date,
    role:sql<string>`case when ${mail.folder}='sent' then 'sent' else 'received' end`,
    text:sql<string>`left(${mail.bodyText},12000)`,
    clipped:sql<boolean>`length(${mail.bodyText})>12000`,
    provider:sql<string>`case when ${mail.outlookMessageId} is not null then 'Outlook' when ${mail.gmailMessageId} is not null then 'Gmail' else 'Zephyx' end`
  }).from(mail).where(and(eq(mail.userId,userId),eq(mail.isDraft,false),
    inArray(mail.folder,["inbox","sent","archive","starred"]),sql`length(trim(${mail.bodyText}))>0`,
    q?sql`strpos(lower(concat_ws(' ',${mail.subject},${mail.fromEmail},${mail.fromName},${mail.toAddresses}::text,${mail.bodyText})),lower(${q}))>0`:undefined
  )).orderBy(desc(date),desc(mail.id)).limit(20);
}

export async function analyzeMemory(userId:string,body:unknown) {
  const input=prepareMemory(body);
  if(!process.env.GEMINI_API_KEY?.trim()) return {state:"NOT_CONFIGURED",items:[]};
  const raw=await generateText(instruction,JSON.stringify(input),{
    scopeKey:"user:"+userId,consentGranted:true,memory:true
  });
  return {state:"READY",items:parseMemory(raw,input.sources)};
}
