import { MailMemory } from "./mail-memory";
import { useI18n } from "@/hooks/use-i18n";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";

const labels: Record<string,string> = {
  subject:"email.subject", body:"provider.body", recipients:"email.to",
  givenName:"provider.givenName", surname:"provider.surname", addresses:"provider.addresses",
  start:"provider.start", end:"provider.end",
};
const keys = { drafts:["subject","recipients","body"], contacts:["givenName","surname","addresses"], calendar:["subject","start","end"] };
export type EditorKind = keyof typeof keys;
type EditorProps = {
  base: string; kind: EditorKind; id?: string; close: () => void; saved: () => void;
};

export function OutlookEditor(props: EditorProps) {
  return <OutlookEditorForm key={JSON.stringify([props.base, props.kind, props.id])} {...props} />;
}

function OutlookEditorForm({ base, kind, id, close, saved }: EditorProps) {
  const { t } = useI18n();
  const path = base + "/editor/" + kind;
  const source = useQuery({ queryKey:["outlook-editor",base,kind,id], enabled:Boolean(id), staleTime:0,
    queryFn:() => customFetch<{ fields:Record<string,string>; etag:string }>(path + "/" + encodeURIComponent(id!), { responseType:"json" }),
  });
  const [fields,setFields] = useState<Record<string,string>>({});
  const [original,setOriginal] = useState<{ fields:Record<string,string>; etag:string }>();
  if (source.data && !source.isFetching && !original) {
    setOriginal(source.data);
    setFields(source.data.fields);
  }
  const save = useMutation({mutationFn:async () => {
    const changes = Object.fromEntries(Object.entries(fields).filter(([key,value]) => value !== original?.fields[key]));
    await customFetch(path,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({id,etag:original?.etag,fields:changes}),responseType:"auto"});
  },onSuccess:saved});
  return <form className="space-y-2 rounded border p-3" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
    {keys[kind].map(key => <label key={key} className="block">{t(labels[key])}{(key === "start" || key === "end") && " (UTC)"}
      {key === "body" ? <textarea className="block w-full rounded border bg-background p-2" value={fields[key] ?? ""}
        onChange={e => setFields({...fields,[key]:e.target.value})} /> :
      <input className="block w-full rounded border bg-background p-2" type={["start","end"].includes(key) ? "datetime-local" : "text"}
        step="1" value={fields[key] ?? ""} onChange={e => setFields({...fields,[key]:e.target.value})} />}
    </label>)}
    {kind==="drafts" && <MailMemory read={()=>({id:"current-draft",role:"draft",
      subject:fields.subject||"",text:fields.body||"",provider:"Outlook"})}/>}
    {source.isError && <p role="alert">{t("provider.failed")} <bdi>{source.error.message}</bdi></p>}
    {save.isError && <p role="alert">{t("provider.failed")} <bdi>{save.error.message}</bdi></p>}
    <Button type="submit" disabled={save.isPending || Boolean(id && !original)}>{t("common.save")}</Button>
    <Button variant="ghost" type="button" onClick={close}>{t("provider.close")}</Button>
  </form>;
}
