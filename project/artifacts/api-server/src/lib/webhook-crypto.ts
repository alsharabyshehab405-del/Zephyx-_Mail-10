import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function key(): Buffer {
  const raw = process.env.WEBHOOK_ENCRYPTION_KEY?.trim();
  if (!raw) throw Object.assign(new Error("WEBHOOK_ENCRYPTION_KEY is not configured"), { statusCode: 500 });
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length === 32) return decoded;
  throw Object.assign(new Error("WEBHOOK_ENCRYPTION_KEY must be 32 bytes as 64 hex characters or base64"), { statusCode: 500 });
}

export function encryptWebhookSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptWebhookSecret(value: string): string {
  const [version, ivB64, tagB64, ciphertextB64] = value.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || !ciphertextB64) throw new Error("Stored webhook secret is invalid");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Stored webhook secret could not be decrypted");
  }
}
