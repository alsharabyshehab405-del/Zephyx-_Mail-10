import { pool } from "@workspace/db";
import { createHash, randomUUID } from "node:crypto";
import { analyzeMemory } from "./memory.js";
import { tags } from "./memory-core.js";

const invalid=()=>Object.assign(new Error("Invalid memory settings"),{statusCode:400});
const eligible="e.status='sent' AND NOT e.is_draft AND e.folder IN ('sent','inbox','archive','starred') AND length(trim(e.body_text))>0";
const cols=`e.id,e.subject,e.from_email AS sender,coalesce(e.sent_at,e.created_at) AS date,
 case when e.folder='sent' then 'sent' else 'received' end AS role,
 left(e.body_text,12000) AS text, length(e.body_text)>12000 AS clipped,
 case when e.outlook_message_id is not null then 'Outlook' when e.gmail_message_id is not null then 'Gmail' else 'Zephyx' end AS provider`;

export async function smartSearch(user:string,question:unknown,page:unknown){
  if(typeof question!=="string" || question.length>500 || !Number.isSafeInteger(page) || Number(page)<0)throw invalid();
  const terms=Array.from(new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]))
    .filter(x=>x.length>1 && !/^(the|and|are|was|what|who|from|when|did|my|في|عن|على|متى|هل|من|ما|الذي|كم|هو)$/u.test(x)).slice(0,24);
  const q=question.trim();
  const searchCols=cols.replace("left(e.body_text,12000)", "substring(e.body_text from greatest(1,coalesce((SELECT min(nullif(strpos(lower(e.body_text),term),0)) FROM unnest($2::text[]) AS term),1)-600) for 12000)");
  const rows=await pool.query(`WITH ranked AS (
    SELECT e.id,coalesce(e.sent_at,e.created_at) AS stamp,
     (SELECT coalesce(sum(CASE WHEN strpos(lower(e.subject),word)>0 THEN 5
       WHEN strpos(lower(concat_ws(' ',e.from_email,e.from_name,e.to_addresses::text)),word)>0 THEN 4
       WHEN strpos(lower(e.body_text),word)>0 THEN 1 ELSE 0 END),0) FROM unnest($2::text[]) AS word) AS score
     FROM emails e WHERE e.user_id=$1 AND ${eligible}
    ), picked AS (SELECT * FROM ranked WHERE score>0 OR $3='' ORDER BY score DESC,stamp DESC,id LIMIT 21 OFFSET $4)
    SELECT ${searchCols} FROM picked JOIN emails e ON e.id=picked.id AND e.user_id=$1 ORDER BY picked.score DESC,picked.stamp DESC,e.id`,
    [user,terms.length?terms:[q.toLowerCase()],q,Number(page)*20]);
  return {rows:rows.rows.slice(0,20),more:rows.rows.length>20};
}

async function context(user:string,id:string){
  const rows=await pool.query(`SELECT ${cols} FROM emails b JOIN emails e ON e.user_id=b.user_id AND
    e.account_id IS NOT DISTINCT FROM b.account_id AND (e.id=b.id OR e.id=b.reply_to_id OR
    e.reply_to_id=b.id OR e.thread_id=b.id OR e.id=b.thread_id OR e.thread_id=nullif(b.thread_id,'')
    OR e.gmail_thread_id=nullif(b.gmail_thread_id,'') OR e.message_id=nullif(b.in_reply_to,'')
    OR e.in_reply_to=nullif(b.message_id,'') OR e."references" ? b.message_id OR b."references" ? e.message_id)
    WHERE b.user_id=$1 AND b.id=$2 AND b.folder NOT IN ('trash','spam') AND ${eligible}
    ORDER BY (e.id=b.id) DESC,EXISTS (SELECT 1 FROM zephyx_memory_items m WHERE m.user_id=e.user_id AND m.email_id=e.id AND NOT m.done AND m.kind IN ('mine','theirs','pending')) DESC,abs(extract(epoch from (coalesce(e.sent_at,e.created_at)-coalesce(b.sent_at,b.created_at)))),e.id LIMIT 10`,[user,id]);
  return rows.rows;
}
type Row={id:string;role:string;date:Date|string;text:string;files?:boolean};
export function fit(rows:Row[]){
  const limit=Math.min(rows.length,10);
  return rows.slice(0,limit).map(row=>{
    const n=Math.min(12000,Math.floor(24000/limit));
    return {...row,date:row.date?new Date(row.date).toISOString():"",text:row.text.trim().slice(0,n),clipped:row.text.length>n};
  });
}
async function preflight(user:string,b:Record<string,unknown>){
  const {rows}=await pool.query("SELECT revision FROM zephyx_memory_settings WHERE user_id=$1 AND preflight",[user]);
  if(!rows.length)return {state:"OFF",items:[]};
  if(typeof b.text!=="string" || !b.text.trim() || b.text.length>12000)throw invalid();
  const related=typeof b.reply==="string" && b.reply?await context(user,b.reply):[];
  const sources=[...fit(related).slice(0,6).map(m=>({...m,text:m.text.slice(0,2000)})),
    {role:"draft",text:b.text,files:b.files===true}];
  if(!(await pool.query("SELECT 1 FROM zephyx_memory_settings WHERE user_id=$1 AND revision=$2 AND preflight",[user,rows[0].revision])).rowCount)return {state:"OFF",items:[]};
  return analyzeMemory(user,{sources,consentGranted:true,locale:b.locale,offset:b.offset});
}
export async function memoryAction(user:string,action:string,b:Record<string,unknown>){
  if(action==="check-enabled")return {enabled:!!(await pool.query("SELECT 1 FROM zephyx_memory_settings WHERE user_id=$1 AND preflight",[user])).rowCount};
  if(action==="rank")return smartSearch(user,b.query,b.page);
  if(action==="preflight")return preflight(user,b);
  if(action==="settings"){
    if(typeof b.enabled!=="boolean"||typeof b.preflight!=="boolean"||typeof b.locale!=="string"||!tags.has(b.locale)
      ||typeof b.hours!=="number"||![0,24,48,72,168].includes(b.hours)||!Number.isInteger(b.offset)||Math.abs(Number(b.offset))>840
      ||((b.enabled||b.preflight)&&b.consentGranted!==true))throw invalid();
    await pool.query(`INSERT INTO zephyx_memory_settings AS p(user_id,enabled,preflight,hours,locale,utc_offset,revision,consent_at,reminders_from)
       VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $2 OR $3 THEN now() END,CASE WHEN $4::integer>0 THEN now() END)
       ON CONFLICT(user_id) DO UPDATE SET enabled=$2,preflight=$3,hours=$4,locale=$5,utc_offset=$6,revision=$7,
       consent_at=excluded.consent_at,lease_until=null,last_error=false,
       reminders_from=CASE WHEN p.hours>0 AND excluded.hours>0 THEN p.reminders_from ELSE excluded.reminders_from END`,
       [user,b.enabled,b.preflight,b.hours,b.locale,b.offset,randomUUID()]);
  }else if(action==="forget"){
    await pool.query("DELETE FROM zephyx_memory_settings WHERE user_id=$1",[user]);
  }else if(action==="dismiss" && typeof b.id==="string"){
    await pool.query("INSERT INTO zephyx_memory_dismissed SELECT user_id,id FROM zephyx_memory_late WHERE user_id=$1 AND id=$2 ON CONFLICT DO NOTHING",[user,b.id]);
  }else if(action==="mark" && typeof b.id==="string" && typeof b.done==="boolean"){
    await pool.query("UPDATE zephyx_memory_items SET done=$3,manual=true,updated_at=now() WHERE user_id=$1 AND id=$2",[user,b.id,b.done]);
  }else if(action!=="dashboard" && action!=="alerts")throw invalid();
  const settings=(await pool.query("SELECT enabled,preflight,hours,last_error,last_run FROM zephyx_memory_settings WHERE user_id=$1",[user])).rows[0];
  const late=settings?.hours?(await pool.query("SELECT id,subject,sent FROM zephyx_memory_late WHERE user_id=$1 ORDER BY sent DESC LIMIT 50",[user])).rows:[];
  if(action==="alerts")return {late};
  const items=settings?(await pool.query(`SELECT m.*,e.subject FROM zephyx_memory_items m JOIN emails e ON e.user_id=m.user_id AND e.id=m.email_id
    WHERE m.user_id=$1 AND e.folder NOT IN ('trash','spam') AND NOT EXISTS (SELECT 1 FROM emails x WHERE x.id=m.proof_id AND x.folder IN ('trash','spam'))
    ORDER BY m.done,m.updated_at DESC LIMIT 200`,[user])).rows:[];
  return {settings,items,late,configured:Boolean(process.env.GEMINI_API_KEY?.trim())};
}

// Claim a short lease without holding a database transaction during the provider call.
export async function scanNext(){
  if(!process.env.GEMINI_API_KEY?.trim())return false;
  const claim=await pool.query(`WITH pick AS (SELECT user_id FROM zephyx_memory_settings
     WHERE enabled AND consent_at IS NOT NULL AND (lease_until IS NULL OR lease_until<now())
     ORDER BY last_run NULLS FIRST,user_id LIMIT 1 FOR UPDATE SKIP LOCKED)
     UPDATE zephyx_memory_settings p SET lease_until=now()+interval '5 minutes',last_run=now()
     FROM pick WHERE p.user_id=pick.user_id RETURNING p.*`);
  const pref=claim.rows[0];
  if(!pref)return false;
  const user= pref.user_id;
  const key=[user,pref.revision];
  let anchor="";
  try{
    const pick=await pool.query(`SELECT e.id FROM emails e LEFT JOIN zephyx_memory_scan s ON s.user_id=e.user_id AND s.email_id=e.id
      WHERE e.user_id=$1 AND ${eligible} AND (s.email_id IS NULL OR s.retry_at<=now())
      ORDER BY coalesce(e.sent_at,e.created_at) DESC,e.id LIMIT 1`,[user]);
    anchor=pick.rows[0]?.id;
    if(!anchor){
      await pool.query("UPDATE zephyx_memory_settings SET lease_until=now()+interval '1 minute' WHERE user_id=$1 AND revision=$2",key);
      return true;
    }
    const sources=fit(await context(user,anchor));
    if(!sources.length || !(await pool.query("SELECT 1 FROM zephyx_memory_settings WHERE user_id=$1 AND revision=$2 AND enabled",key)).rowCount)return true;
    const report=await analyzeMemory(user,{sources,locale:pref.locale,offset:pref.utc_offset,consentGranted:true});
    if(report.state!=="READY")throw invalid();
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const still=await client.query("SELECT 1 FROM zephyx_memory_settings WHERE user_id=$1 AND revision=$2 AND enabled FOR UPDATE",key);
      if(still.rowCount){
        // A message may have been trashed or removed while Gemini was working.
        const valid=await client.query(`SELECT e.id FROM emails e WHERE e.user_id=$1 AND e.id=ANY($2::text[]) AND ${eligible} FOR SHARE`,[user,sources.map(x=>x.id)]);
        if(valid.rowCount!==sources.length)throw invalid();
        for(const i of report.items){
          if(!["mine","theirs","pending","change","fulfilled","answered"].includes(i.kind))continue;
          const source=sources[i.first.index], proof=i.next?sources[i.next.index]:undefined;
          const done=i.kind==="fulfilled"||i.kind==="answered";
          const kind=i.kind==="fulfilled"?(source.role==="sent"?"mine":"theirs"):i.kind==="answered"?"pending":i.kind;
          const canonical=(value:string)=>value.normalize("NFKC").toLowerCase().replace(/[\s.،,;:!?؟。]+/gu," ").trim();
          const id=createHash("sha256").update(JSON.stringify([user,source.id,kind,canonical(i.first.quote),kind==="change"?proof?.id:null])).digest("hex");
          await client.query(`INSERT INTO zephyx_memory_items AS m(id,user_id,email_id,kind,title,quote,due,proof_id,proof,done)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT(id) DO UPDATE SET done=true,proof_id=excluded.proof_id,proof=excluded.proof,updated_at=now()
            WHERE NOT m.manual AND NOT m.done AND excluded.done`,
            [id,user,source.id,kind,i.title,i.first.quote,i.due||null,proof?.id??null,i.next?.quote??null,done]);
        }
        await client.query(`INSERT INTO zephyx_memory_scan(user_id,email_id) VALUES($1,$2)
          ON CONFLICT(user_id,email_id) DO UPDATE SET retry_at=null`,[user,anchor]);
        await client.query("UPDATE zephyx_memory_settings SET lease_until=now()+interval '10 seconds',last_error=false WHERE user_id=$1",[user]);
      }
      await client.query("COMMIT");
    }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
    return true;
  }catch{
    await pool.query("UPDATE zephyx_memory_settings SET last_error=true,lease_until=now()+interval '1 minute' WHERE user_id=$1 AND revision=$2",key);
    if(anchor)await pool.query(`INSERT INTO zephyx_memory_scan(user_id,email_id,retry_at)
      SELECT p.user_id,e.id,now()+interval '30 minutes' FROM zephyx_memory_settings p JOIN emails e ON e.user_id=p.user_id
      WHERE p.user_id=$1 AND p.revision=$2 AND e.id=$3
      ON CONFLICT(user_id,email_id) DO UPDATE SET retry_at=excluded.retry_at`,[...key,anchor]);
    return false;
  }
}
