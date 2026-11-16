// Dependency-free helpers for Gmail push notifications (users.watch / Pub/Sub).
// Kept separate from gmail.service.ts so they can be unit-tested without a database or network.

// Previously a literal inside startGmailWatch(); kept as the default so existing deployments behave as before.
export const DEFAULT_GMAIL_PUBSUB_TOPIC_NAME = "projects/novamail-504404/topics/novamail-gmail-events";

const TOPIC_NAME_PATTERN = /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/topics\/[A-Za-z][A-Za-z0-9._~+%-]{2,254}$/;

/** Topic passed to users.watch. Override with GMAIL_PUBSUB_TOPIC_NAME ("projects/<project-id>/topics/<topic>"). */
export function gmailPubSubTopicName(env: Record<string, string | undefined> = process.env): string {
  const configured = env["GMAIL_PUBSUB_TOPIC_NAME"]?.trim();
  if (!configured) return DEFAULT_GMAIL_PUBSUB_TOPIC_NAME;
  if (!TOPIC_NAME_PATTERN.test(configured)) {
    throw Object.assign(
      new Error("Gmail integration is misconfigured: GMAIL_PUBSUB_TOPIC_NAME must look like projects/<project-id>/topics/<topic>"),
      { statusCode: 503 },
    );
  }
  return configured;
}

type WatchLogger = (fields: Record<string, unknown>, message: string) => void;

/**
 * Starts the Gmail watch without letting a failure undo an OAuth connection that is already saved.
 * Push notifications are an optimisation (the web client also polls /api/gmail/sync), so a failure is logged
 * (never silently dropped) and reported to the caller as `false`.
 */
export async function tryStartGmailWatch<T>(
  account: T | undefined,
  start: (account: T) => Promise<unknown>,
  warn: WatchLogger,
): Promise<boolean> {
  if (!account) return false;
  try {
    await start(account);
    return true;
  } catch (error) {
    const candidate = error as Error & { statusCode?: number; upstreamStatus?: number };
    warn(
      { errorName: candidate?.name, statusCode: candidate?.statusCode, upstreamStatus: candidate?.upstreamStatus },
      "Gmail push notifications could not be started; the Gmail connection was saved and polling sync still works",
    );
    return false;
  }
}
