import { graphRequest, oauthError } from "./outlook.oauth.js";

export function itemKey(id: unknown) {
  if (typeof id !== "string" || !id || id === "." || id === ".." || id.length > 2048) throw oauthError("Invalid item", 400);
  return encodeURIComponent(id);
}
const paths = { drafts: "me/messages", calendar: "me/events", contacts: "me/contacts" } as const;
type Kind = keyof typeof paths;
export function editorKind(value: string): Kind {
  if (value === "drafts" || value === "calendar" || value === "contacts") return value;
  throw oauthError("Unsupported item", 400);
}
type Recipient = { emailAddress: { address: string } };
type GraphRecord = { "@odata.etag": string; subject?: string; body?: { content: string }; isDraft?: boolean;
  toRecipients?: Recipient[]; start?: { dateTime: string }; end?: { dateTime: string };
  givenName?: string; surname?: string; emailAddresses?: { address: string }[] };
export async function readEditor(token: string, kind: Kind, id: string) {
  const select = { drafts: "subject,body,isDraft,toRecipients", calendar: "subject,start,end", contacts: "givenName,surname,emailAddresses" };
  const item = await graphRequest<GraphRecord>(paths[kind] + "/" + itemKey(id) + "?$select=" + select[kind], token);
  if (kind === "drafts" && !item.isDraft) throw oauthError("This message is no longer a draft", 409);
  const fields: Record<string, string> = kind === "drafts" ?
    { subject: item.subject ?? "", body: item.body?.content ?? "", recipients: item.toRecipients?.map(row => row.emailAddress.address).join(", ") ?? "" } :
    kind === "contacts" ? { givenName: item.givenName ?? "", surname: item.surname ?? "", addresses: item.emailAddresses?.map(row => row.address).join(", ") ?? "" } :
    { subject: item.subject ?? "", start: item.start?.dateTime.slice(0,19) ?? "", end: item.end?.dateTime.slice(0,19) ?? "" };
  return { fields, etag: item["@odata.etag"] };
}
export async function saveEditor(token: string, kind: Kind, id: string | undefined, fields: unknown, etag?: string) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw oauthError("Invalid fields", 400);
  if (id && (!etag || typeof etag !== "string" || /[\r\n]/.test(etag) || etag.trim() === "*")) throw oauthError("Reload the item before editing", 409);
  const allowed = { drafts: ["subject","body","recipients"], contacts: ["givenName","surname","addresses"], calendar: ["subject","start","end"] };
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed[kind].includes(key) || typeof value !== "string" || value.length > (key === "body" ? 500000 : 4000)) throw oauthError("Invalid field", 400);
    if (key === "body") body.body = { contentType: "text", content: value };
    else if (key === "recipients" || key === "addresses") {
      const addresses = value.split(/[,;]/).map(v => v.trim()).filter(Boolean);
      if (addresses.some(v => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) throw oauthError("Invalid email address", 400);
      if (kind === "drafts") body.toRecipients = addresses.map(address => ({ emailAddress: { address } }));
      else body.emailAddresses = addresses.map(address => ({ address }));
    } else if (key === "start" || key === "end") {
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value) || !Number.isFinite(Date.parse(value + "Z"))) throw oauthError("Invalid UTC date", 400);
      body[key] = { dateTime: value, timeZone: "UTC" };
    } else body[key] = value;
  }
  if (!Object.keys(body).length) throw oauthError("No changes to save", 400);
  if (!id && kind === "calendar" && (!body.subject || !body.start || !body.end)) throw oauthError("Enter a title, start and end", 400);
  if (id && kind === "drafts") {
    const current = await graphRequest<{isDraft: boolean}>(paths.drafts + "/" + itemKey(id) + "?$select=isDraft", token);
    if (!current.isDraft) throw oauthError("Message already sent", 409);
  }
  await graphRequest(paths[kind] + (id ? "/" + itemKey(id) : ""), token, { method: id ? "PATCH" : "POST", body, etag });
}
