import dns from "node:dns/promises";
import net from "node:net";

type SafeWebhookTarget = { url: URL; address: string; family: 4 | 6 };

const TRANSIENT_DNS_ERROR_CODES = new Set(["EAI_AGAIN", "ETIMEOUT", "ESERVFAIL", "ECONNREFUSED", "ECANCELLED"]);

function ipv4ToNumber(ip: string): number {
  return ip.split(".").reduce((value, octet) => value * 256 + Number(octet), 0) >>> 0;
}

function blockedIpv4(ip: string): boolean {
  const n = ipv4ToNumber(ip);
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && ip.split(".")[2] === "0") || (a === 192 && b === 0 && ip.split(".")[2] === "2") || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0 && ip.split(".")[2] === "113") || a >= 224 || n === 0;
}

function ipv6Segments(ip: string): number[] | null {
  const clean = ip.toLowerCase().split("%", 1)[0];
  const halves = clean.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const expandV4 = (part: string): string[] => {
    if (!part.includes(".")) return [part];
    const n = ipv4ToNumber(part);
    return [(n >>> 16).toString(16), (n & 0xffff).toString(16)];
  };
  const expandedLeft = left.flatMap(expandV4);
  const expandedRight = right.flatMap(expandV4);
  const missing = 8 - expandedLeft.length - expandedRight.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const segments = halves.length === 2
    ? [...expandedLeft, ...Array(missing).fill("0"), ...expandedRight]
    : [...expandedLeft, ...expandedRight];
  if (segments.length !== 8) return null;
  const nums = segments.map((part) => Number.parseInt(part, 16));
  return nums.every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffff) ? nums : null;
}

function blockedIpv6(ip: string): boolean {
  const segments = ipv6Segments(ip);
  if (!segments) return true;
  const first = segments[0];
  const isUnspecified = segments.every((value) => value === 0);
  const isLoopback1 = segments.slice(0, 7).every((value) => value === 0) && segments[7] === 1;
  const isUniqueLocal = (first & 0xfe00) === 0xfc00;
  const isLinkLocal = (first & 0xffc0) === 0xfe80;
  const isMulticast = (first & 0xff00) === 0xff00;
  const isIpv4Mapped = segments.slice(0, 5).every((value) => value === 0) && segments[5] === 0xffff;
  if (isIpv4Mapped) {
    const ipv4 = `${segments[6] >>> 8}.${segments[6] & 255}.${segments[7] >>> 8}.${segments[7] & 255}`;
    return blockedIpv4(ipv4);
  }
  // Other IPv6 forms that embed an IPv4 address must be judged by that IPv4 address as well:
  // IPv4-compatible (::a.b.c.d, also covers :: and ::1), NAT64 (64:ff9b::/96) and 6to4 (2002::/16).
  const embeddedIpv4 = (high: number, low: number) => `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`;
  const isIpv4Compatible = segments.slice(0, 6).every((value) => value === 0);
  const isNat64 = segments[0] === 0x64 && segments[1] === 0xff9b && segments.slice(2, 6).every((value) => value === 0);
  const is6to4 = first === 0x2002;
  if (isIpv4Compatible || isNat64) {
    if (blockedIpv4(embeddedIpv4(segments[6], segments[7]))) return true;
  }
  if (is6to4 && blockedIpv4(embeddedIpv4(segments[1], segments[2]))) return true;
  return isUnspecified || isLoopback1 || isUniqueLocal || isLinkLocal || isMulticast || (first & 0xffc0) === 0xfe00;
}

function isBlocked(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return blockedIpv4(ip);
  if (family === 6) return blockedIpv6(ip);
  return true;
}

export async function resolveSafeWebhookTarget(rawUrl: string): Promise<SafeWebhookTarget> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:") throw Object.assign(new Error("Webhook URL must use HTTPS"), { statusCode: 400 });
  if (url.username || url.password) throw Object.assign(new Error("Webhook URL must not contain credentials"), { statusCode: 400 });
  const hostname = url.hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname === "metadata.google.internal" || hostname.endsWith(".metadata.google.internal")) {
    throw Object.assign(new Error("Webhook URL targets a private or local host"), { statusCode: 400 });
  }
  const directIp = net.isIP(hostname);
  if (directIp) {
    if (isBlocked(hostname)) throw Object.assign(new Error("Webhook URL targets a private or reserved address"), { statusCode: 400 });
    return { url, address: hostname, family: directIp as 4 | 6 };
  }
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    const safe = records.find((record) => !isBlocked(record.address));
    if (!records.length || !safe) throw Object.assign(new Error("Webhook URL resolves to a private or reserved address"), { statusCode: 400 });
    return { url, address: safe.address, family: safe.family as 4 | 6 };
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode) throw error;
    // Temporary resolver failures must stay retryable for the delivery worker; only a definitive failure
    // (e.g. ENOTFOUND) is treated as permanent. The HTTP-facing statusCode stays 400 for webhook registration.
    const retryable = TRANSIENT_DNS_ERROR_CODES.has((error as { code?: string }).code ?? "");
    throw Object.assign(new Error("Webhook host could not be resolved safely"), { statusCode: 400, retryable });
  }
}

export async function assertSafeWebhookUrl(rawUrl: string): Promise<URL> {
  return (await resolveSafeWebhookTarget(rawUrl)).url;
}
