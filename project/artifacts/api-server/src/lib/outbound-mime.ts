import { createRequire } from "node:module";
import type { OutboundMessage } from "./mailer.js";

export async function buildOutboundMime(from: string, message: OutboundMessage): Promise<Buffer> {
  const MailComposer = createRequire(import.meta.url)("nodemailer/lib/mail-composer") as new (
    options: OutboundMessage & { from: string; disableFileAccess: boolean; disableUrlAccess: boolean }
  ) => { compile(): { keepBcc: boolean; build(): Promise<Buffer> } };
  const mime = new MailComposer({ ...message, from, disableFileAccess: true, disableUrlAccess: true }).compile();
  mime.keepBcc = true;
  return mime.build();
}
