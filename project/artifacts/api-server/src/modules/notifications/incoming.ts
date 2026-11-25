import type { emailsTable } from "@workspace/db";
import { createPushAdapter } from "../../lib/external-adapters.js";
import { logger } from "../../lib/logger.js";
import { deliverNotification } from "./notifications.service.js";

export async function notifyIncoming(email: typeof emailsTable.$inferSelect, address: string) {
  if (!["true", "1"].includes(process.env.ENABLE_NOTIFICATIONS ?? "") ||
      email.folder !== "inbox" || email.isRead || email.isDraft) return;
  try {
    const adapter = createPushAdapter();
    await deliverNotification({
      async send(device, notification) {
        const data = {
          userId: email.userId, emailId: email.id, account: email.accountId ?? "local",
          thread: email.threadId ?? email.id,
          important: String(email.isStarred || (email.labels ?? []).includes("IMPORTANT")),
          title: notification.subject || "Zephyx Mail",
          summary: notification.bodyPreview || "",
          accountLabel: notification.showPreview ? address : "",
        };
        await adapter.deliver({ token: device.pushToken, dataOnly: device.platform === "web",
          title: data.title, body: data.summary, data }, AbortSignal.timeout(10000));
        return "sent";
      },
    }, { userId: email.userId, emailId: email.id, eventId: email.id, eventType: "email.received",
      subject: email.subject, bodyPreview: email.bodyText });
  } catch (error) {
    logger.warn({ emailId: email.id, errorName: error instanceof Error ? error.name : "unknown" }, "Incoming notification failed");
  }
}
