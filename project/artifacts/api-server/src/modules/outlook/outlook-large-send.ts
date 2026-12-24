import { fetchWithTimeout } from "../../lib/http-timeout.js";
import type { OutboundAttachment, OutboundMessage } from "../../lib/mailer.js";
import { buildOutboundMime } from "../../lib/outbound-mime.js";
import { oauthError } from "./outlook.oauth.js";

const graph = "https://graph.microsoft.com/v1.0/";
const chunkSize = 10 * 320 * 1024;
export async function sendLargeOutlook(from: string, token: string, message: OutboundMessage, signal?: AbortSignal) {
  const headers = { Authorization: "Bearer " + token };
  const request = (url: string, init: RequestInit) => fetchWithTimeout(url, { ...init, redirect: "error", signal }, { label: "Outlook upload" });
  const post = (path: string, body: object) => request(graph + path, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  function check(response: Response) {
    if (!response.ok) throw oauthError("Outlook rejected the attachment operation (" + response.status + ")", response.status);
  }
  const mime = await buildOutboundMime(from, { ...message, attachments: [] });
  const created = await request(graph + "me/messages", { method: "POST", headers: { ...headers, "Content-Type": "text/plain" }, body: mime.toString("base64") });
  check(created);
  const { id } = await created.json() as { id: string };
  if (!id) throw oauthError("Microsoft returned no draft ID", 502);
  const path = "me/messages/" + encodeURIComponent(id);
  async function attach(file: OutboundAttachment) {
    const size = file.content.length;
    if (size < 3 * 1024 * 1024) {
      check(await post(path + "/attachments", { "@odata.type": "#microsoft.graph.fileAttachment", name: file.filename,
        contentType: file.contentType, contentBytes: file.content.toString("base64") }));
      return;
    }
    const session = await post(path + "/attachments/createUploadSession", {
      AttachmentItem: { attachmentType: "file", name: file.filename, size, contentType: file.contentType },
    });
    check(session);
    const data: unknown = await session.json();
    if (!data || typeof data !== "object" || !("uploadUrl" in data) || typeof data.uploadUrl !== "string")
      throw oauthError("Missing Microsoft upload URL", 502);
    const url = new URL(data.uploadUrl);
    if (url.protocol !== "https:" || url.username || url.password) throw oauthError("Invalid Microsoft upload session", 502);
    for (let start = 0; start < size; start += chunkSize) {
      const end = Math.min(start + chunkSize, size);
      const response = await request(url.href, { method: "PUT", headers: {
        "Content-Type": "application/octet-stream", "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + size,
      }, body: new Uint8Array(file.content.subarray(start, end)) });
      check(response);
      if (end < size) {
        const progress: unknown = await response.json();
        const ranges: unknown = progress && typeof progress === "object" && "nextExpectedRanges" in progress
          ? progress.nextExpectedRanges : undefined;
        const range: unknown = Array.isArray(ranges) ? ranges[0] : undefined;
        if (typeof range !== "string" || !/^\d+(-\d*)?$/.test(range) || Number(range.split("-")[0]) !== end)
          throw oauthError("Unexpected Outlook upload offset", 502);
      } else if (response.status !== 201) throw oauthError("Incomplete Outlook attachment", 502);
    }
  }
  try {
    for (const file of message.attachments ?? []) await attach(file);
    signal?.throwIfAborted();
  } catch (error) {
    await fetchWithTimeout(graph + path, { method: "DELETE", headers, redirect: "error" }, { label: "Discard incomplete draft" }).catch(() => undefined);
    throw error;
  }
  let sent: Response;
  try { sent = await request(graph + path + "/send", { method: "POST", headers }); }
  catch (cause) { throw Object.assign(new Error("Check Outlook Sent Items before retrying", { cause }), { code: "DELIVERY_UNKNOWN" }); }
  if (sent.status === 202) return;
  if (sent.status >= 500 || sent.status === 408 || sent.ok) throw Object.assign(new Error("Outlook delivery unconfirmed"), { code: "DELIVERY_UNKNOWN" });
  throw oauthError("Outlook did not send the draft (" + sent.status + ")", sent.status);
}
