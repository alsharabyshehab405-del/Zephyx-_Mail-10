import { assertSafeAttachment, MAX_ATTACHMENT_SIZE_V3, scanAttachment } from "../../lib/attachment-security.js";
import { fetchWithTimeout } from "../../lib/http-timeout.js";
import { graphRequest, oauthError } from "./outlook.oauth.js";

type FileInfo = { id: string; name: string; size: number; contentType?: string; "@odata.type": string };
const fields = "id,name,size,contentType";
const fileType = "#microsoft.graph.fileAttachment";
const base = (id: string) => "me/messages/" + encodeURIComponent(id) + "/attachments";

export async function listOutlookFiles(messageId: string, token: string) {
  const files = [];
  let path: string | undefined = base(messageId) + "?$select=" + fields;
  while (path) {
    const page: { value: FileInfo[]; "@odata.nextLink"?: string } = await graphRequest(path, token);
    for (const item of page.value) {
      if (item["@odata.type"] === fileType) files.push({ id: item.id, name: item.name, size: item.size });
    }
    path = page["@odata.nextLink"];
  }
  return files;
}

export async function downloadOutlookFile(messageId: string, attachmentId: string, token: string) {
  const path = base(messageId) + "/" + encodeURIComponent(attachmentId);
  const item = await graphRequest<FileInfo>(path + "?$select=" + fields, token);
  if (item["@odata.type"] !== fileType) throw oauthError("This attachment is not a file", 422);
  if (item.size > MAX_ATTACHMENT_SIZE_V3) throw oauthError("Attachment exceeds 25 MB", 413);
  const response = await fetchWithTimeout("https://graph.microsoft.com/v1.0/" + path + "/$value", {
    redirect: "error", headers: { authorization: "Bearer " + token, Prefer: 'IdType="ImmutableId"' },
  }, { label: "Microsoft attachment" });
  if (!response.ok || !response.body) throw oauthError("Microsoft attachment download failed", 502);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ATTACHMENT_SIZE_V3) {
        await reader.cancel();
        throw oauthError("Attachment exceeds 25 MB", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const contents = Buffer.concat(chunks, size);
  assertSafeAttachment(contents, item.contentType, item.name);
  await scanAttachment(contents, item.name);
  return contents;
}
