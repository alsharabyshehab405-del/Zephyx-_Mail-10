import { and, eq, inArray, sql } from "drizzle-orm";
import https from "node:https";
import {
  db,
  webhookDeliveryOutboxTable,
  organizationWebhooksTable,
  type WebhookDeliveryOutbox,
} from "@workspace/db";
import {
  createQueue,
  loadQueueConfig,
  queueJobId,
  queueMaxAttempts,
  QUEUE_NAMES,
  type QueueRuntimeConfig,
} from "./queue-config.js";
import { logger } from "./logger.js";
import { sanitizeQueueError } from "./outbox.js";
import { signWebhookPayload } from "./webhook-signature.js";
import { decryptWebhookSecret } from "./webhook-crypto.js";
import { resolveSafeWebhookTarget } from "./webhook-ssrf.js";
import { recordWebhookDelivery } from "./observability.js";
import type { DbExecutor } from "./outbox.js";

export type WebhookDeliveryJob = {
  outboxId: string;
  webhookId: string;
  eventId: string;
  event: string;
};
let queueContext: ReturnType<typeof createQueue<WebhookDeliveryJob>> | null = null;

function getWebhookQueue(config = loadQueueConfig()) {
  if (!queueContext)
    queueContext = createQueue<WebhookDeliveryJob>(QUEUE_NAMES.webhookDelivery, config);
  return queueContext;
}
export function webhookDeliveryJobId(jobKey: string): string {
  return queueJobId(QUEUE_NAMES.webhookDelivery, jobKey);
}

export async function closeWebhookDeliveryQueue(): Promise<void> {
  if (!queueContext) return;
  await queueContext.queue.close();
  await queueContext.connection.quit();
  queueContext = null;
}

export async function enqueueWebhookEvent(
  input: {
    organizationId: string;
    eventId: string;
    event: string;
    targetType: string;
    targetId: string;
    userId: string | null;
    metadata: Record<string, string | number | boolean | null>;
  },
  executor: DbExecutor = db,
): Promise<number> {
  const webhooks = await executor
    .select()
    .from(organizationWebhooksTable)
    .where(
      and(
        eq(organizationWebhooksTable.organizationId, input.organizationId),
        eq(organizationWebhooksTable.active, true),
      ),
    );
  if (!webhooks.length) return 0;
  const payload = JSON.stringify({
    id: input.eventId,
    type: input.event,
    organizationId: input.organizationId,
    target: { type: input.targetType, id: input.targetId },
    actor: input.userId ? { id: input.userId } : null,
    metadata: input.metadata,
    createdAt: new Date().toISOString(),
  });
  let inserted = 0;
  const eventAliases: Record<string, string[]> = {
    "security.incident.created": ["incident.created"],
    "security.incident.updated": ["incident.updated"],
    "incident.created": ["security.incident.created"],
    "incident.updated": ["security.incident.updated"],
  };
  for (const webhook of webhooks) {
    const subscribed =
      webhook.events.includes("*") ||
      webhook.events.includes(input.event) ||
      (eventAliases[input.event] ?? []).some((alias) => webhook.events.includes(alias));
    if (!subscribed) continue;
    const jobKey = `${webhook.id}:${input.eventId}`;
    const [row] = await executor
      .insert(webhookDeliveryOutboxTable)
      .values({
        webhookId: webhook.id,
        organizationId: input.organizationId,
        eventId: input.eventId,
        event: input.event,
        payload,
        jobKey,
        queueName: QUEUE_NAMES.webhookDelivery,
        availableAt: new Date(),
        maxAttempts: queueMaxAttempts(),
      })
      .onConflictDoNothing({ target: webhookDeliveryOutboxTable.jobKey })
      .returning();
    if (row) inserted += 1;
  }
  return inserted;
}

export async function publishWebhookDeliveryJob(
  outbox: WebhookDeliveryOutbox,
  config: QueueRuntimeConfig = loadQueueConfig(),
): Promise<void> {
  if (
    outbox.status === "delivery_unknown" ||
    outbox.status === "dead_letter" ||
    outbox.status === "completed"
  )
    return;
  const { queue } = getWebhookQueue(config);
  const jobId = webhookDeliveryJobId(outbox.jobKey);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (["active", "waiting", "waiting-children", "delayed"].includes(state)) return;
    if (state === "failed" || state === "completed") await existing.remove();
  }
  await queue.add(
    outbox.queueName,
    {
      outboxId: outbox.id,
      webhookId: outbox.webhookId,
      eventId: outbox.eventId,
      event: outbox.event,
    },
    { jobId, attempts: 1, removeOnComplete: true, removeOnFail: false },
  );
}

export async function reserveDueWebhookJobs(
  executor: DbExecutor,
  limit = 100,
  now = new Date(),
  leaseMs?: number,
): Promise<WebhookDeliveryOutbox[]> {
  const effectiveLeaseMs = leaseMs ?? loadQueueConfig().leaseMs;
  const boundedLimit = Math.max(1, Math.min(1_000, Math.trunc(limit)));
  const leaseExpiresAt = new Date(now.getTime() + effectiveLeaseMs);
  const result = await executor.execute(sql`
    WITH due AS (
      SELECT id FROM webhook_delivery_outbox
      WHERE status IN ('pending'::dispatch_status, 'failed'::dispatch_status)
        AND available_at <= ${now}
        AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
        AND attempts < max_attempts
      ORDER BY available_at ASC, id ASC
      FOR UPDATE SKIP LOCKED LIMIT ${boundedLimit}
    )
    UPDATE webhook_delivery_outbox AS outbox
    SET status = 'publishing'::dispatch_status, lease_expires_at = ${leaseExpiresAt}, updated_at = now()
    FROM due WHERE outbox.id = due.id RETURNING outbox.*
  `);
  const ids = result.rows.map((row) => String((row as { id: string }).id));
  return ids.length
    ? executor
        .select()
        .from(webhookDeliveryOutboxTable)
        .where(inArray(webhookDeliveryOutboxTable.id, ids))
    : [];
}

export async function releaseWebhookPublishingJob(id: string, error: unknown): Promise<void> {
  await db
    .update(webhookDeliveryOutboxTable)
    .set({
      status: "failed",
      leaseExpiresAt: null,
      nextAttemptAt: new Date(),
      lastError: sanitizeQueueError(error),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(webhookDeliveryOutboxTable.id, id),
        eq(webhookDeliveryOutboxTable.status, "publishing"),
      ),
    );
}

export async function publishDueWebhookJobs(
  limit = 100,
  config: QueueRuntimeConfig = loadQueueConfig(),
): Promise<number> {
  const due = await reserveDueWebhookJobs(db, limit, new Date(), config.leaseMs);
  let published = 0;
  for (const outbox of due) {
    try {
      await publishWebhookDeliveryJob(outbox, config);
      published += 1;
    } catch (error) {
      await releaseWebhookPublishingJob(outbox.id, error);
      logger.warn(
        {
          queue: outbox.queueName,
          jobId: webhookDeliveryJobId(outbox.jobKey),
          error: sanitizeQueueError(error),
        },
        "Could not publish webhook delivery job",
      );
    }
  }
  return published;
}

export async function claimWebhookDeliveryJob(
  outboxId: string,
  leaseMs: number,
  now = new Date(),
): Promise<WebhookDeliveryOutbox | null> {
  const lease = new Date(now.getTime() + leaseMs);
  const result = await db.execute(sql`
    UPDATE webhook_delivery_outbox SET status = 'processing'::dispatch_status, attempts = attempts + 1,
      lease_expires_at = ${lease}, next_attempt_at = NULL, updated_at = now()
    WHERE id = ${outboxId} AND attempts < max_attempts AND (
      (status IN ('pending'::dispatch_status, 'publishing'::dispatch_status) AND available_at <= ${now})
      OR (status = 'failed'::dispatch_status AND (next_attempt_at IS NULL OR next_attempt_at <= ${now}))
      OR (status = 'processing'::dispatch_status AND lease_expires_at < ${now})
    ) RETURNING id
  `);
  const id = (result.rows[0] as { id?: string } | undefined)?.id;
  if (!id) return null;
  return (
    (
      await db
        .select()
        .from(webhookDeliveryOutboxTable)
        .where(eq(webhookDeliveryOutboxTable.id, id))
        .limit(1)
    )[0] ?? null
  );
}

export function isRetryableWebhookStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export async function completeWebhookDelivery(
  outbox: WebhookDeliveryOutbox,
  durationMs: number,
  statusCode: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(webhookDeliveryOutboxTable)
      .set({
        status: "completed",
        leaseExpiresAt: null,
        completedAt: new Date(),
        durationMs,
        lastError: null,
        lastStatusCode: statusCode,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(webhookDeliveryOutboxTable.id, outbox.id),
          eq(webhookDeliveryOutboxTable.status, "processing"),
        ),
      );
    await tx
      .update(organizationWebhooksTable)
      .set({ failureCount: 0, lastDeliveryAt: new Date(), updatedAt: new Date() })
      .where(eq(organizationWebhooksTable.id, outbox.webhookId));
  });
}

export async function failWebhookDelivery(
  outbox: WebhookDeliveryOutbox,
  error: unknown,
  backoffMs: number,
  statusCode?: number,
  permanent = false,
): Promise<"failed" | "dead_letter"> {
  const dead = permanent || outbox.attempts >= outbox.maxAttempts;
  const status = dead ? "dead_letter" : "failed";
  const nextAttemptAt = new Date(Date.now() + backoffMs * 2 ** Math.max(0, outbox.attempts - 1));
  const safeMessage = sanitizeQueueError(error);
  await db.transaction(async (tx) => {
    await tx
      .update(webhookDeliveryOutboxTable)
      .set({
        status,
        leaseExpiresAt: null,
        lastError: safeMessage,
        lastStatusCode: statusCode ?? null,
        nextAttemptAt: status === "failed" ? nextAttemptAt : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(webhookDeliveryOutboxTable.id, outbox.id),
          eq(webhookDeliveryOutboxTable.status, "processing"),
        ),
      );
    await tx
      .update(organizationWebhooksTable)
      .set({
        failureCount: sql`${organizationWebhooksTable.failureCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(organizationWebhooksTable.id, outbox.webhookId));
  });
  return status;
}

async function postWebhookPinned(
  target: Awaited<ReturnType<typeof resolveSafeWebhookTarget>>,
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ statusCode: number }> {
  return await new Promise((resolve, reject) => {
    const request = https.request(
      {
        protocol: "https:",
        hostname: target.url.hostname.replace(/^\[/, "").replace(/\]$/, ""),
        port: target.url.port ? Number(target.url.port) : 443,
        path: `${target.url.pathname}${target.url.search}`,
        method: "POST",
        servername: target.url.hostname.replace(/^\[/, "").replace(/\]$/, ""),
        lookup: (_hostname, options, callback) => {
        const resolved = {
          address: target.address,
          family: target.family,
        };

        if (
          typeof options === "object" &&
          options !== null &&
          "all" in options &&
          options.all
        ) {
          callback(null, [resolved]);
          return;
        }

        callback(null, resolved.address, resolved.family);
      },
        headers: {
          ...headers,
          host: target.url.host,
          "content-length": Buffer.byteLength(body).toString(),
        },
        signal,
      },
      (response) => {
        response.resume();
        response.once("end", () => resolve({ statusCode: response.statusCode ?? 0 }));
      },
    );
    request.once("error", reject);
    request.end(body);
  });
}

export async function processWebhookDeliveryJob(
  job: { id?: string; data: WebhookDeliveryJob },
  config: QueueRuntimeConfig,
  signal?: AbortSignal,
): Promise<"completed" | "skipped" | "failed" | "dead_letter"> {
  const startedAt = Date.now();
  const outbox = await claimWebhookDeliveryJob(job.data.outboxId, config.leaseMs);
  if (!outbox) return "skipped";
  const [webhook] = await db
    .select()
    .from(organizationWebhooksTable)
    .where(
      and(
        eq(organizationWebhooksTable.id, outbox.webhookId),
        eq(organizationWebhooksTable.organizationId, outbox.organizationId),
      ),
    )
    .limit(1);
  if (!webhook || !webhook.active) {
    return await failWebhookDelivery(
      outbox,
      new Error("Webhook is missing or inactive"),
      config.backoffMs,
      undefined,
      true,
    );
  }
  if (!webhook.secretEncrypted) {
    return await failWebhookDelivery(
      outbox,
      new Error("Webhook secret must be rotated before delivery"),
      config.backoffMs,
      undefined,
      true,
    );
  }
  const controller = new AbortController();
  const forwardAbort = () =>
    controller.abort(signal?.reason ?? new Error("Worker is shutting down"));
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener("abort", forwardAbort, { once: true });
  const timeout = setTimeout(
    () => controller.abort(new Error("Webhook delivery timeout")),
    Math.min(config.jobTimeoutMs, 30_000),
  );
  timeout.unref();
  try {
    const target = await resolveSafeWebhookTarget(webhook.url);
    const secret = decryptWebhookSecret(webhook.secretEncrypted);
    const signed = signWebhookPayload(secret, outbox.payload);
    const response = await postWebhookPinned(
      target,
      outbox.payload,
      {
        "content-type": "application/json",
        "user-agent": "Zephyx-Webhook/1.0",
        "x-zephyx-event": outbox.event,
        "x-zephyx-event-id": outbox.eventId,
        "x-zephyx-timestamp": String(signed.timestamp),
        "x-zephyx-nonce": signed.nonce,
        "x-zephyx-signature": signed.signature,
        "idempotency-key": outbox.eventId,
      },
      controller.signal,
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      const error = new Error(`Webhook endpoint returned HTTP ${response.statusCode}`);
      const permanent = !isRetryableWebhookStatus(response.statusCode);
      const result = await failWebhookDelivery(
        outbox,
        error,
        config.backoffMs,
        response.statusCode,
        permanent,
      );
      recordWebhookDelivery(
        result === "dead_letter" ? "dead_letter" : "failed",
        Date.now() - startedAt,
      );
      return result;
    }
    await completeWebhookDelivery(outbox, Date.now() - startedAt, response.statusCode);
    recordWebhookDelivery("completed", Date.now() - startedAt);
    logger.info(
      {
        jobId: job.id,
        webhookId: outbox.webhookId,
        event: outbox.event,
        attempt: outbox.attempts,
        durationMs: Date.now() - startedAt,
        status: "completed",
      },
      "Webhook delivery completed",
    );
    return "completed";
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;
    // statusCode 400 marks validation failures (permanent) except temporary DNS failures flagged `retryable`.
    const permanent = statusCode === 400 && (error as { retryable?: boolean }).retryable !== true;
    const result = await failWebhookDelivery(outbox, error, config.backoffMs, undefined, permanent);
    recordWebhookDelivery(
      result === "dead_letter" ? "dead_letter" : "failed",
      Date.now() - startedAt,
    );
    logger.error(
      {
        jobId: job.id,
        webhookId: outbox.webhookId,
        event: outbox.event,
        attempt: outbox.attempts,
        status: result,
        error: sanitizeQueueError(error),
      },
      "Webhook delivery failed",
    );
    return result;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

export async function recoverExpiredWebhookJobs(now = new Date()): Promise<void> {
  await db.execute(sql`
    UPDATE webhook_delivery_outbox SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter'::dispatch_status ELSE 'failed'::dispatch_status END,
      lease_expires_at = NULL, next_attempt_at = CASE WHEN attempts >= max_attempts THEN NULL ELSE ${now}::timestamptz END, updated_at = now()
    WHERE status IN ('processing'::dispatch_status, 'publishing'::dispatch_status) AND lease_expires_at IS NOT NULL AND lease_expires_at < ${now}
  `);
}
