import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";

const labels: Record<string, [string, string]> = {
  subject: ["العنوان","Subject"], body:["نص الرسالة","Message text"], recipients:["إلى","To"],
  givenName:["الاسم","Given name"], surname:["اسم العائلة","Surname"], addresses:["البريد الإلكتروني","Email addresses"],
  start:["البداية (UTC)","Start (UTC)"], end:["النهاية (UTC)","End (UTC)"],
};
const keys = { drafts:["subject","recipients","body"], contacts:["givenName","surname","addresses"], calendar:["subject","start","end"] };
export type EditorKind = keyof typeof keys;
export function OutlookEditor({ base, kind, id, ar, close, saved }: {
  base: string; kind: EditorKind; id?: string; ar: boolean; close: () => void; saved: () => void;
}) {
  const path = base + "/editor/" + kind;
  const source = useQuery({ queryKey:["outlook-editor",base,kind,id], enabled:Boolean(id), staleTime:0,
    queryFn:() => customFetch<{ fields:Record<string,string>; etag:string }>(path + "/" + encodeURIComponent(id!), { responseType:"json" }),
  });
  const [fields,setFields] = useState<Record<string,string>>({});
  const [original,setOriginal] = useState<{ fields:Record<string,string>; etag:string }>();
  useEffect(() => {
    if (source.data && !source.isFetching && !original) { setOriginal(source.data); setFields(source.data.fields); }
  },[source.data,source.isFetching,original]);
  const save = useMutation({mutationFn:async () => {
    const changes = Object.fromEntries(Object.entries(fields).filter(([key,value]) => value !== original?.fields[key]));
    await customFetch(path,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({id,etag:original?.etag,fields:changes}),responseType:"auto"});
  },onSuccess:saved});
  return <form className="space-y-2 rounded border p-3" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
    {keys[kind].map(key => <label key={key} className="block">{labels[key][ar ? 0 : 1]}
      {key === "body" ? <textarea className="block w-full rounded border bg-background p-2" value={fields[key] ?? ""}
        onChange={e => setFields({...fields,[key]:e.target.value})} /> :
      <input className="block w-full rounded border bg-background p-2" type={["start","end"].includes(key) ? "datetime-local" : "text"}
        step="1" value={fields[key] ?? ""} onChange={e => setFields({...fields,[key]:e.target.value})} />}
    </label>)}
    {source.isError && <p role="alert">{source.error.message}</p>}
    {save.isError && <p role="alert">{save.error.message}</p>}
    <Button type="submit" disabled={save.isPending || Boolean(id && !original)}>{ar ? "حفظ في Outlook" : "Save in Outlook"}</Button>
    <Button variant="ghost" type="button" onClick={close}>{ar ? "إغلاق" : "Close"}</Button>
  </form>;
}
