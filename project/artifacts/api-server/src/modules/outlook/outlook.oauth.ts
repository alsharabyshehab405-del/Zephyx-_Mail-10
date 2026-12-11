import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { fetchWithTimeout } from "../../lib/http-timeout.js";

export const CALLBACK_PATH = "/api/auth/microsoft/callback";
export const SCOPES =
  "offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send";
export const ORGANIZER_SCOPES = SCOPES + " https://graph.microsoft.com/Calendars.ReadWrite https://graph.microsoft.com/Contacts.ReadWrite";
export const oauthError = (message: string, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });
export function outlookConfig(env: NodeJS.ProcessEnv = process.env) {
  if (!/^(true|1)$/i.test(env.ENABLE_OUTLOOK?.trim() ?? ""))
    throw oauthError("Outlook is disabled", 503);
  for (const name of [
    "MICROSOFT_CLIENT_ID",
    "MICROSOFT_CLIENT_SECRET",
    "MICROSOFT_REDIRECT_URI",
    "MICROSOFT_TOKEN_ENCRYPTION_KEY",
    "NOVAMAIL_WEB_URL",
  ]) {
    if (!env[name]?.trim()) throw oauthError(`${name} is required`, 503);
  }
  const tenant = env.MICROSOFT_TENANT_ID?.trim() || "common";
  if (!/^(common|organizations|consumers|[0-9a-f-]{36})$/i.test(tenant))
    throw oauthError("Invalid MICROSOFT_TENANT_ID", 503);
  const redirect = new URL(env.MICROSOFT_REDIRECT_URI!.trim());
  const web = new URL(env.NOVAMAIL_WEB_URL!.trim());
  for (const url of [redirect, web]) {
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(
          env.NODE_ENV !== "production" &&
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(url.hostname)
        ))
    )
      throw oauthError("Microsoft URLs must use HTTPS", 503);
  }
  if (redirect.pathname !== CALLBACK_PATH || redirect.origin !== web.origin)
    throw oauthError(
      "Microsoft callback must use the app origin and /api/auth/microsoft/callback",
      503,
    );
  if (!/^[a-f0-9]{64}$/i.test(env.MICROSOFT_TOKEN_ENCRYPTION_KEY!.trim()))
    throw oauthError("MICROSOFT_TOKEN_ENCRYPTION_KEY must be 64 hex characters", 503);
  return {
    clientId: env.MICROSOFT_CLIENT_ID!.trim(),
    clientSecret: env.MICROSOFT_CLIENT_SECRET!.trim(),
    redirectUri: redirect.href,
    webOrigin: web.origin,
    tenant,
    key: Buffer.from(env.MICROSOFT_TOKEN_ENCRYPTION_KEY!.trim(), "hex"),
  };
}
export function isOutlookConfigured() {
  try {
    outlookConfig();
    return true;
  } catch {
    return false;
  }
}
export function seal(value: string, purpose = "token"): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", outlookConfig().key, iv);
  cipher.setAAD(Buffer.from(`outlook-v1:${purpose}`));
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    bytes.toString("base64url"),
  ].join(".");
}
export function unseal(value: string, purpose = "token"): string {
  try {
    const [version, iv, tag, data, extra] = value.split(".");
    if (version !== "v1" || !iv || !tag || !data || extra !== undefined) throw new Error();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      outlookConfig().key,
      Buffer.from(iv, "base64url"),
    );
    decipher.setAAD(Buffer.from(`outlook-v1:${purpose}`));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw oauthError("Invalid or expired Microsoft connection data");
  }
}
export function beginAuthorization(userId: string, organizer = false) {
  const config = outlookConfig();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const cookie = seal(
    JSON.stringify({ userId, state, verifier, organizer, expires: Date.now() + 600_000 }),
    "oauth-cookie",
  );
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: organizer ? ORGANIZER_SCOPES : SCOPES,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return {
    cookie,
    url: `https://login.microsoftonline.com/${config.tenant}/oauth2/v2.0/authorize?${params}`,
  };
}
export function verifyAuthorization(cookie: string, state: string) {
  const data = JSON.parse(unseal(cookie, "oauth-cookie")) as {
    userId: string;
    state: string;
    verifier: string;
    organizer?: boolean;
    expires: number;
  };
  if (
    typeof data.state !== "string" ||
    typeof data.userId !== "string" ||
    typeof data.verifier !== "string" ||
    !Number.isFinite(data.expires) ||
    data.expires <= Date.now() ||
    Buffer.byteLength(state) !== Buffer.byteLength(data.state) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(data.state))
  )
    throw oauthError("Invalid or expired Microsoft connection request");
  return data;
}
export type Tokens = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
};
export async function tokenRequest(fields: Record<string, string>): Promise<Tokens> {
  const config = outlookConfig();
  const response = await fetchWithTimeout(
    `https://login.microsoftonline.com/${config.tenant}/oauth2/v2.0/token`,
    {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...(fields.grant_type === "refresh_token" ? {} : { scope: SCOPES }),
        ...fields,
      }),
    },
    { label: "Microsoft OAuth" },
  );
  const data = (await response.json()) as Tokens & { error?: string };
  if (!response.ok)
    throw oauthError(
      data.error === "invalid_grant"
        ? "Reconnect Microsoft account"
        : "Microsoft authorization failed",
      data.error === "invalid_grant" ? 401 : 502,
    );
  if (!data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0)
    throw oauthError("Microsoft returned invalid tokens", 502);
  return data;
}
export async function graphRequest<T>(path: string, token: string, write?: { method: "PATCH" | "POST"; body: object; etag?: string }): Promise<T> {
  const url = new URL(path, "https://graph.microsoft.com/v1.0/");
  if (
    url.origin !== "https://graph.microsoft.com" ||
    !url.pathname.startsWith("/v1.0/") ||
    url.username ||
    url.password
  )
    throw oauthError("Invalid Graph URL", 502);
  const response = await fetchWithTimeout(
    url,
    {
      redirect: "error",
      method: write?.method ?? "GET",
      body: write ? JSON.stringify(write.body) : undefined,
      headers: {
        ...(write && { "content-type": "application/json" }),
        ...(write?.etag && { "If-Match": write.etag }),
        authorization: `Bearer ${token}`,
        Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"',
      },
    },
    { label: "Microsoft Graph" },
  );
  if (!response.ok) {
    const retrySeconds = Number(response.headers.get("Retry-After"));
    throw Object.assign(oauthError("Microsoft mailbox request failed", response.status === 401 ? 401 : 502), {
      graphStatus: response.status,
      retryMs: Number.isFinite(retrySeconds) && retrySeconds > 0 ? retrySeconds * 1000 : 0,
    });
  }
  if (response.status === 204 || response.status === 202) return undefined as T;
  return (await response.json()) as T;
}
