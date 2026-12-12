import { customFetch } from "@workspace/api-client-react";
import type { ComposeAttachment } from "@/components/compose-modal";

type Payload = { subject: string; attachments: ComposeAttachment[]; [field: string]: unknown };
export type QueuedMail = { id: string; owner: string; payload: Payload; files: File[];
  draftId?: string; started?: number; problem?: string };
const changed = () => window.dispatchEvent(new Event("zephyx:outbox-change"));
async function store<T>(mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve,reject) => {
    const req = indexedDB.open("zephyx-outlook-outbox",1);
    req.onupgradeneeded = () => req.result.createObjectStore("mail",{keyPath:"id"}).createIndex("owner","owner");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve,reject) => {
      const tx = database.transaction("mail",mode);
      const op = action(tx.objectStore("mail"));
      tx.oncomplete = () => resolve(op.result);
      tx.onabort = () => reject(tx.error ?? op.error);
    });
  } finally { database.close(); }
}
export function queuedFor(owner:string) {
  return store<QueuedMail[]>("readonly",s => s.index("owner").getAll(owner));
}
async function persist(mail:QueuedMail) {
  await store("readwrite",s => s.put(mail));
  changed();
}
export async function queueMail(owner:string,payload:Payload,files:File[],draftId?:string) {
  if (!navigator.locks) throw new Error("This browser cannot queue offline mail safely");
  await navigator.locks.request(lockName(owner),async ()=>{
    if(draftId && (await queuedFor(owner)).some(m=>m.draftId===draftId))throw new Error("Draft already queued");
    await persist({ id:crypto.randomUUID(),owner,payload,files,draftId });
  });
}
const lockName = (owner:string) => "zephyx-outlook-delivery-" + owner;
export async function discardQueued(owner:string,id:string) {
  await navigator.locks.request(lockName(owner),async () => {
    const item = await store<QueuedMail|undefined>("readonly",s => s.get(id));
    if (item?.owner === owner) await store("readwrite",s => s.delete(id));
  });
  changed();
}
export async function flushQueued(owner:string) {
  if (!navigator.onLine || !navigator.locks) return;
  await navigator.locks.request(lockName(owner),{ifAvailable:true},async lock => {
    if (!lock) return;
    for (const mail of await queuedFor(owner)) {
      if (mail.problem) continue;
      // Draft PATCH does not support replay after an ambiguous network failure.
      if(mail.started && mail.draftId) { mail.problem="Check Sent"; await persist(mail); continue; }
      if(mail.payload.scheduledAt && Date.parse(String(mail.payload.scheduledAt))<=Date.now()){
        mail.problem="Schedule elapsed";await persist(mail);continue;
      }
      const headers = {"X-Zephyx-Outbox-Owner":owner};
      try {
        while (mail.files.length) {
          const file = mail.files[0]!;
          const attachment = await customFetch<ComposeAttachment>("/api/emails/attachments",{
            method:"POST",headers:{...headers,"Content-Type":file.type || "application/octet-stream","X-File-Name":encodeURIComponent(file.name)},
            body:file,responseType:"json",
          });
          mail.payload.attachments.push(attachment);
          mail.files.shift();
          await persist(mail);
        }
        if (!mail.started) { mail.started = Date.now(); await persist(mail); }
        if (Date.now() - mail.started >= 23 * 3600000) throw new Error("Check Sent Items before sending again");
        const path = mail.draftId ? "/api/emails/" + encodeURIComponent(mail.draftId) + "/draft" : "/api/emails";
        await customFetch(path,{
          method:mail.draftId ? "PATCH" : "POST", headers:{...headers,"Content-Type":"application/json","Idempotency-Key":mail.id},
          body:JSON.stringify({...mail.payload,...(mail.draftId ? {sendNow:true} : {isDraft:false})}),responseType:"json",
        });
        await store("readwrite",s => s.delete(mail.id));
        changed();
      } catch (error) {
        const status = (error as {status?:number}).status;
        if (!navigator.onLine || error instanceof TypeError || status === 401 || status === 429 ) return;
        if (status === 409 && mail.started && Date.now() - mail.started < 23 * 3600000) continue;
        mail.problem = error instanceof Error ? error.message : "Unable to deliver queued message";
        await persist(mail);
      }
    }
  });
}
