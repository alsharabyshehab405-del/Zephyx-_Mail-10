import { createHash, randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  auditLogsTable,
  emailSecurityReportsTable,
  emailSecurityFeedbackTable,
  emailThreatAnalysesTable,
  emailAiPhishingAnalysesTable,
  organizationsTable,
  organizationApiKeysTable,
  organizationMembersTable,
  organizationWebhooksTable,
  securityIncidentsTable,
  usersTable,
  type Organization,
  type OrganizationMember,
} from "@workspace/db";
import { db } from "@workspace/db";
import { threatAnalysisProviderStatus } from "../security/threat-analysis-provider.js";
import { writeAuditLog } from "../../lib/audit.js";
import { encryptWebhookSecret } from "../../lib/webhook-crypto.js";
import { assertSafeWebhookUrl } from "../../lib/webhook-ssrf.js";
import { enqueueWebhookEvent } from "../../lib/webhook-delivery.js";
import { logger } from "../../lib/logger.js";
import { csvEscape } from "../../lib/csv-safe.js";
import { OWNER_CHANGE_MESSAGE, assertMembershipChangeAllowed, nextResolvedAt } from "./membership-rules.js";

export type OrganizationRole = "owner" | "admin" | "security_analyst" | "auditor" | "member";
export type IncidentSeverity = "low" | "medium" | "high" | "critical";
export type IncidentStatus = "open" | "investigating" | "contained" | "resolved";

const privilegedRoles = new Set<OrganizationRole>(["owner", "admin"]);
const securityRoles = new Set<OrganizationRole>(["owner", "admin", "security_analyst", "auditor"]);

function fail(message: string, statusCode: number): never {
  throw Object.assign(new Error(message), { statusCode });
}

function slugify(value: string): string {
  const slug = value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70);
  return slug || `org-${Date.now()}`;
}

function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function serializeDate(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

export async function getOrganizationAccess(userId: string, organizationId: string): Promise<{ organization: Organization; membership: OrganizationMember }> {
  const [row] = await db
    .select({ organization: organizationsTable, membership: organizationMembersTable })
    .from(organizationMembersTable)
    .innerJoin(organizationsTable, eq(organizationsTable.id, organizationMembersTable.organizationId))
    .where(and(eq(organizationMembersTable.organizationId, organizationId), eq(organizationMembersTable.userId, userId)))
    .limit(1);
  if (!row) fail("Organization not found or access denied", 404);
  return row;
}

export function requireRole(role: OrganizationRole, allowed: ReadonlySet<OrganizationRole>): void {
  if (!allowed.has(role)) fail("Insufficient organization permission", 403);
}

export async function listOrganizations(userId: string) {
  const rows = await db
    .select({ organization: organizationsTable, role: organizationMembersTable.role })
    .from(organizationMembersTable)
    .innerJoin(organizationsTable, eq(organizationsTable.id, organizationMembersTable.organizationId))
    .where(eq(organizationMembersTable.userId, userId))
    .orderBy(asc(organizationsTable.name));
  return rows.map(({ organization, role }) => ({
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    role,
    createdAt: organization.createdAt.toISOString(),
  }));
}

export async function createOrganization(userId: string, name: string) {
  const baseSlug = slugify(name);
  let slug = baseSlug;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const [existing] = await db.select({ id: organizationsTable.id }).from(organizationsTable).where(eq(organizationsTable.slug, slug)).limit(1);
    if (!existing) break;
    slug = `${baseSlug}-${attempt + 2}`;
  }
  const id = crypto.randomUUID();
  // One transaction: a failure after the first insert used to leave an organization nobody could manage.
  const organization = await db.transaction(async (tx) => {
    const [created] = await tx.insert(organizationsTable).values({ id, name: name.trim(), slug, createdBy: userId }).returning();
    await tx.insert(organizationMembersTable).values({ id: crypto.randomUUID(), organizationId: id, userId, role: "owner" });
    return created!;
  });
  await writeOrganizationAudit(userId, id, "organization.created", "organization", id, { name: organization.name });
  return { id: organization.id, name: organization.name, slug: organization.slug, role: "owner" as const, createdAt: organization.createdAt.toISOString() };
}

export async function listMembers(userId: string, organizationId: string) {
  await getOrganizationAccess(userId, organizationId);
  const rows = await db
    .select({ member: organizationMembersTable, user: usersTable })
    .from(organizationMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, organizationMembersTable.userId))
    .where(eq(organizationMembersTable.organizationId, organizationId))
    .orderBy(asc(usersTable.email));
  return rows.map(({ member, user }) => ({
    id: member.id,
    userId: user.id,
    email: user.email,
    name: user.displayName ?? `${user.firstName} ${user.lastName}`.trim(),
    role: member.role,
    createdAt: member.createdAt.toISOString(),
  }));
}

export async function addMember(actorId: string, organizationId: string, email: string, role: OrganizationRole) {
  const access = await getOrganizationAccess(actorId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  if (role === "owner") fail("Owner transfer requires an explicit ownership workflow", 400);
  const [user] = await db.select({ id: usersTable.id, email: usersTable.email, firstName: usersTable.firstName, lastName: usersTable.lastName, displayName: usersTable.displayName }).from(usersTable).where(eq(usersTable.email, email.toLowerCase())).limit(1);
  if (!user) fail("User must register before being added to an organization", 404);
  const [existingMembership] = await db.select({ role: organizationMembersTable.role }).from(organizationMembersTable).where(and(eq(organizationMembersTable.organizationId, organizationId), eq(organizationMembersTable.userId, user.id))).limit(1);
  assertMembershipChangeAllowed(existingMembership?.role, role);
  const [member] = await db.insert(organizationMembersTable).values({ id: crypto.randomUUID(), organizationId, userId: user.id, role }).onConflictDoUpdate({ target: [organizationMembersTable.organizationId, organizationMembersTable.userId], set: { role, updatedAt: new Date() }, setWhere: ne(organizationMembersTable.role, "owner") }).returning();
  // setWhere makes the owner guard atomic: if the membership became "owner" after the check above, nothing is updated.
  if (!member) fail(OWNER_CHANGE_MESSAGE, 400);
  await writeOrganizationAudit(actorId, organizationId, "organization.member_upserted", "user", user.id, { role });
  return { id: member.id, userId: user.id, email: user.email, name: user.displayName ?? `${user.firstName} ${user.lastName}`.trim(), role: member.role, createdAt: member.createdAt.toISOString() };
}

export async function updateMemberRole(actorId: string, organizationId: string, memberId: string, role: OrganizationRole) {
  const access = await getOrganizationAccess(actorId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const [target] = await db.select().from(organizationMembersTable).where(and(eq(organizationMembersTable.id, memberId), eq(organizationMembersTable.organizationId, organizationId))).limit(1);
  if (!target) fail("Organization member not found", 404);
  assertMembershipChangeAllowed(target.role, role);
  const [updated] = await db.update(organizationMembersTable).set({ role, updatedAt: new Date() }).where(and(eq(organizationMembersTable.id, memberId), ne(organizationMembersTable.role, "owner"))).returning();
  if (!updated) fail(OWNER_CHANGE_MESSAGE, 400);
  await writeOrganizationAudit(actorId, organizationId, "organization.member_role_changed", "membership", memberId, { role });
  return updated;
}

export async function getSecuritySummary(userId: string, organizationId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, securityRoles);
  const members = await db.select({ userId: organizationMembersTable.userId }).from(organizationMembersTable).where(eq(organizationMembersTable.organizationId, organizationId));
  const userIds = members.map((member) => member.userId);
  // Threat Protection v1 rows predate organization tagging. Do not expose personal/account-scoped rows in an organization summary.
  const analyses: Array<{ overallRisk: string; spamScore: number; malwareStatus: string }> = [];
  const incidents = await db.select({ status: securityIncidentsTable.status, severity: securityIncidentsTable.severity }).from(securityIncidentsTable).where(eq(securityIncidentsTable.organizationId, organizationId));
  const feedback = await db.select({ feedbackType: emailSecurityFeedbackTable.feedbackType }).from(emailSecurityFeedbackTable).where(eq(emailSecurityFeedbackTable.organizationId, organizationId));
  const aiPhishing = userIds.length ? await db.select({ verdict: emailAiPhishingAnalysesTable.verdict, riskScore: emailAiPhishingAnalysesTable.riskScore }).from(emailAiPhishingAnalysesTable).where(and(eq(emailAiPhishingAnalysesTable.organizationId, organizationId), inArray(emailAiPhishingAnalysesTable.userId, userIds))) : [];
  const completedAiPhishing = aiPhishing.filter((row) => row.verdict !== "not_configured");
  const riskSummary = { safe: 0, suspicious: 0, dangerous: 0, blocked: 0 };
  for (const analysis of completedAiPhishing) {
    if (analysis.verdict === "blocked" || analysis.verdict === "dangerous") riskSummary.dangerous += 1;
    else if (analysis.verdict === "suspicious") riskSummary.suspicious += 1;
    else if (analysis.verdict === "safe") riskSummary.safe += 1;
  }
  const openIncidents = incidents.filter((incident) => incident.status !== "resolved").length;
  const criticalIncidents = incidents.filter((incident) => incident.severity === "critical" && incident.status !== "resolved").length;
  return {
    organization: { id: access.organization.id, name: access.organization.name, slug: access.organization.slug, role: access.membership.role },
    members: userIds.length,
    analyzedMessages: analyses.length,
    riskSummary,
    averageSpamScore: completedAiPhishing.length ? Math.round(completedAiPhishing.reduce((sum, item) => sum + item.riskScore, 0) / completedAiPhishing.length) : 0,
    openIncidents,
    criticalIncidents,
    reports: { spam: feedback.filter((row) => row.feedbackType === "spam").length, phishing: feedback.filter((row) => row.feedbackType === "phishing").length },
    aiPhishing: { enabled: access.organization.aiPhishingEnabled && Boolean(access.organization.aiPhishingConsentAt), provider: threatAnalysisProviderStatus(), analyzedMessages: completedAiPhishing.length, safe: completedAiPhishing.filter((row) => row.verdict === "safe").length, suspicious: completedAiPhishing.filter((row) => row.verdict === "suspicious").length, dangerous: completedAiPhishing.filter((row) => row.verdict === "dangerous").length, blocked: completedAiPhishing.filter((row) => row.verdict === "blocked").length, averageRiskScore: completedAiPhishing.length ? Math.round(completedAiPhishing.reduce((sum, row) => sum + row.riskScore, 0) / completedAiPhishing.length) : 0 },
    providerState: "NOT_CONFIGURED" as const,
    generatedAt: new Date().toISOString(),
  };
}

export async function updateAiPhishingConsent(userId: string, organizationId: string, enabled: boolean) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const consentAt = enabled ? new Date() : null;
  const [organization] = await db.update(organizationsTable).set({ aiPhishingEnabled: enabled, aiPhishingConsentAt: consentAt, updatedAt: new Date() }).where(eq(organizationsTable.id, organizationId)).returning();
  await writeOrganizationAudit(userId, organizationId, enabled ? "ai.phishing.consent_enabled" : "ai.phishing.consent_disabled", "organization", organizationId, { enabled });
  return { organizationId, enabled: organization.aiPhishingEnabled, consentAt: organization.aiPhishingConsentAt?.toISOString() ?? null, provider: threatAnalysisProviderStatus() };
}

export async function listIncidents(userId: string, organizationId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, securityRoles);
  const rows = await db.select().from(securityIncidentsTable).where(eq(securityIncidentsTable.organizationId, organizationId)).orderBy(desc(securityIncidentsTable.createdAt));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), resolvedAt: serializeDate(row.resolvedAt) }));
}

export async function createIncident(userId: string, organizationId: string, input: { title: string; description: string; severity: IncidentSeverity }) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, securityRoles);
  const [incident] = await db.insert(securityIncidentsTable).values({ id: crypto.randomUUID(), organizationId, title: input.title.trim(), description: input.description.trim(), severity: input.severity, createdBy: userId }).returning();
  await writeOrganizationAudit(userId, organizationId, "incident.created", "incident", incident.id, { severity: input.severity });
  return { ...incident, createdAt: incident.createdAt.toISOString(), updatedAt: incident.updatedAt.toISOString(), resolvedAt: null };
}

export async function updateIncident(userId: string, organizationId: string, incidentId: string, input: { status?: IncidentStatus; severity?: IncidentSeverity; assignedTo?: string | null }) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, securityRoles);
  const [existing] = await db.select({ id: securityIncidentsTable.id, status: securityIncidentsTable.status, resolvedAt: securityIncidentsTable.resolvedAt }).from(securityIncidentsTable).where(and(eq(securityIncidentsTable.id, incidentId), eq(securityIncidentsTable.organizationId, organizationId))).limit(1);
  if (!existing) fail("Incident not found", 404);
  if (input.assignedTo) {
    const [assignee] = await db.select({ userId: organizationMembersTable.userId }).from(organizationMembersTable).where(and(eq(organizationMembersTable.organizationId, organizationId), eq(organizationMembersTable.userId, input.assignedTo))).limit(1);
    if (!assignee) fail("Assignee must be a member of the organization", 400);
  }
  // A re-opened incident used to keep its old resolvedAt, and re-patching a resolved one reset it to "now".
  const [updated] = await db.update(securityIncidentsTable).set({ ...input, resolvedAt: nextResolvedAt(existing, input.status), updatedAt: new Date() }).where(eq(securityIncidentsTable.id, incidentId)).returning();
  await writeOrganizationAudit(userId, organizationId, "incident.updated", "incident", incidentId, input);
  return { ...updated, createdAt: updated.createdAt.toISOString(), updatedAt: updated.updatedAt.toISOString(), resolvedAt: serializeDate(updated.resolvedAt) };
}

export async function listAuditLogs(userId: string, organizationId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, new Set(["owner", "admin", "security_analyst", "auditor"]));
  const rows = await db.select().from(auditLogsTable).where(eq(auditLogsTable.organizationId, organizationId)).orderBy(desc(auditLogsTable.createdAt)).limit(200);
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

export async function createApiKey(userId: string, organizationId: string, name: string, expiresAt?: Date | null) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const secret = `zpx_${randomBytes(24).toString("hex")}`;
  const [key] = await db.insert(organizationApiKeysTable).values({ id: crypto.randomUUID(), organizationId, name: name.trim(), keyPrefix: secret.slice(0, 12), keyHash: hashSecret(secret), createdBy: userId, expiresAt: expiresAt ?? null }).returning();
  await writeOrganizationAudit(userId, organizationId, "api_key.created", "api_key", key.id, { name: key.name });
  return { id: key.id, name: key.name, keyPrefix: key.keyPrefix, secret, expiresAt: serializeDate(key.expiresAt), createdAt: key.createdAt.toISOString() };
}

export async function listApiKeys(userId: string, organizationId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const rows = await db.select().from(organizationApiKeysTable).where(eq(organizationApiKeysTable.organizationId, organizationId)).orderBy(desc(organizationApiKeysTable.createdAt));
  return rows.map((row) => ({ id: row.id, name: row.name, keyPrefix: row.keyPrefix, expiresAt: serializeDate(row.expiresAt), revokedAt: serializeDate(row.revokedAt), lastUsedAt: serializeDate(row.lastUsedAt), createdAt: row.createdAt.toISOString() }));
}

export async function revokeApiKey(userId: string, organizationId: string, keyId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const [key] = await db.update(organizationApiKeysTable).set({ revokedAt: new Date() }).where(and(eq(organizationApiKeysTable.id, keyId), eq(organizationApiKeysTable.organizationId, organizationId))).returning({ id: organizationApiKeysTable.id });
  if (!key) fail("API key not found", 404);
  await writeOrganizationAudit(userId, organizationId, "api_key.revoked", "api_key", keyId, {});
  return { id: key.id, revoked: true };
}

export async function createWebhook(userId: string, organizationId: string, input: { url: string; events: string[] }) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const parsedUrl = await assertSafeWebhookUrl(input.url);
  const secret = `whsec_${randomBytes(24).toString("hex")}`;
  const [webhook] = await db.insert(organizationWebhooksTable).values({ id: crypto.randomUUID(), organizationId, url: parsedUrl.toString(), secretHash: hashSecret(secret), secretEncrypted: encryptWebhookSecret(secret), events: [...new Set(input.events)].slice(0, 20), createdBy: userId }).returning();
  await writeOrganizationAudit(userId, organizationId, "webhook.created", "webhook", webhook.id, { url: webhook.url, events: webhook.events.join(",") });
  return { id: webhook.id, url: webhook.url, events: webhook.events, active: webhook.active, secret, createdAt: webhook.createdAt.toISOString() };
}

export async function rotateWebhookSecret(userId: string, organizationId: string, webhookId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const [existing] = await db.select({ id: organizationWebhooksTable.id }).from(organizationWebhooksTable).where(and(eq(organizationWebhooksTable.id, webhookId), eq(organizationWebhooksTable.organizationId, organizationId))).limit(1);
  if (!existing) fail("Webhook not found", 404);
  const secret = `whsec_${randomBytes(24).toString("hex")}`;
  const [webhook] = await db.update(organizationWebhooksTable).set({ secretHash: hashSecret(secret), secretEncrypted: encryptWebhookSecret(secret), failureCount: 0, updatedAt: new Date() }).where(eq(organizationWebhooksTable.id, webhookId)).returning({ id: organizationWebhooksTable.id, url: organizationWebhooksTable.url, events: organizationWebhooksTable.events, active: organizationWebhooksTable.active });
  await writeOrganizationAudit(userId, organizationId, "webhook.secret_rotated", "webhook", webhookId, {});
  return { ...webhook, secret };
}

export async function listWebhooks(userId: string, organizationId: string) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const rows = await db.select().from(organizationWebhooksTable).where(eq(organizationWebhooksTable.organizationId, organizationId)).orderBy(desc(organizationWebhooksTable.createdAt));
  return rows.map((row) => ({ id: row.id, url: row.url, events: row.events, active: row.active, failureCount: row.failureCount, lastDeliveryAt: serializeDate(row.lastDeliveryAt), secretNeedsRotation: !row.secretEncrypted, createdAt: row.createdAt.toISOString() }));
}

export async function setWebhookActive(userId: string, organizationId: string, webhookId: string, active: boolean) {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, privilegedRoles);
  const [webhook] = await db.update(organizationWebhooksTable).set({ active, updatedAt: new Date() }).where(and(eq(organizationWebhooksTable.id, webhookId), eq(organizationWebhooksTable.organizationId, organizationId))).returning({ id: organizationWebhooksTable.id, active: organizationWebhooksTable.active });
  if (!webhook) fail("Webhook not found", 404);
  await writeOrganizationAudit(userId, organizationId, "webhook.updated", "webhook", webhookId, { active });
  return webhook;
}

export async function writeOrganizationAudit(userId: string | null, organizationId: string, action: string, targetType: string, targetId: string, metadata: Record<string, string | number | boolean | null>) {
  await writeAuditLog({ userId, organizationId, action, targetType, targetId, success: true, metadata });
  try {
    await enqueueWebhookEvent({ organizationId, eventId: crypto.randomUUID(), event: action, targetType, targetId, userId, metadata });
  } catch (error) {
    logger.warn({ error, organizationId, action }, "Webhook event enqueue failed; audit log was preserved");
  }
}

function auditUserLabel(user: { displayName: string | null; firstName: string; lastName: string; email: string } | undefined): string {
  if (!user) return "System / Unknown";
  return user.displayName?.trim() || `${user.firstName} ${user.lastName}`.trim() || user.email;
}

function auditDeviceLabel(metadata: unknown, ipHash: string | null): string {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const record = metadata as Record<string, unknown>;
    const device = [record.deviceName, record.device, record.userAgent].find((value) => typeof value === "string" && value.trim());
    if (device) return String(device).trim();
  }
  return ipHash ? "Protected IP" : "Not available";
}

export async function securityCsv(userId: string, organizationId: string): Promise<string> {
  const access = await getOrganizationAccess(userId, organizationId);
  requireRole(access.membership.role, securityRoles);
  const auditLogs = await listAuditLogs(userId, organizationId);
  const userIds = [...new Set(auditLogs.map((log) => log.userId).filter((id): id is string => Boolean(id)))];
  const users = userIds.length
    ? await db.select({ id: usersTable.id, email: usersTable.email, firstName: usersTable.firstName, lastName: usersTable.lastName, displayName: usersTable.displayName })
      .from(usersTable)
      .where(inArray(usersTable.id, userIds))
    : [];
  const userMap = new Map(users.map((user) => [user.id, auditUserLabel(user)]));
  const lines = [
    ["Date & Time", "User", "Action", "Resource", "IP / Device", "Status"].map(csvEscape).join(","),
  ];
  for (const log of auditLogs) {
    lines.push([
      log.createdAt,
      log.userId ? (userMap.get(log.userId) ?? "Unknown user") : "System",
      log.action,
      `${log.targetType || "—"}${log.targetId ? ` / ${log.targetId}` : ""}`,
      auditDeviceLabel(log.metadata, log.ipHash),
      log.success ? "Success" : "Failed",
    ].map(csvEscape).join(","));
  }
  // UTF-8 BOM keeps Arabic and other Unicode text intact when opened directly in Excel.
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

interface PdfPathCommand {
  command: string;
  args: number[];
}

interface PdfGlyph {
  id: number;
  name?: string;
  advanceWidth: number;
  path: { commands: PdfPathCommand[] };
}

interface PdfFont {
  unitsPerEm: number;
  glyphForCodePoint(codePoint: number): PdfGlyph;
  layout(text: string): { glyphs: PdfGlyph[]; positions: Array<{ xAdvance: number; xOffset: number; yOffset: number }> };
}

interface PdfFontkit {
  openSync(path: string): PdfFont;
}

interface PdfObjectStore {
  objects: Array<string | null>;
  reserve(): number;
  set(id: number, value: string): void;
  add(value: string): number;
}

function pdfEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[\r\n]/g, " ");
}

function pdfText(text: string, size: number, x: number, y: number, font = "/F1", color = "0.08 0.11 0.16"): string {
  return `${color} rg BT ${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${pdfEscape(text)}) Tj ET`;
}

function pdfRect(x: number, y: number, width: number, height: number, fill = "0.96 0.97 0.99"): string {
  return `${fill} rg ${x} ${y} ${width} ${height} re f`;
}

function pdfLine(x1: number, y1: number, x2: number, y2: number, color = "0.90 0.91 0.93"): string {
  return `${color} RG ${x1} ${y1} m ${x2} ${y2} l S`;
}

function isArabicCodePoint(codePoint: number): boolean {
  return (codePoint >= 0x0600 && codePoint <= 0x06ff)
    || (codePoint >= 0x0750 && codePoint <= 0x077f)
    || (codePoint >= 0x08a0 && codePoint <= 0x08ff)
    || (codePoint >= 0xfb50 && codePoint <= 0xfdff)
    || (codePoint >= 0xfe70 && codePoint <= 0xfeff);
}

function hasArabic(text: string): boolean {
  for (const character of text) {
    if (isArabicCodePoint(character.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

function pathToPdf(path: { commands: PdfPathCommand[] }): string {
  let currentX = 0;
  let currentY = 0;
  const commands: string[] = [];
  for (const command of path.commands) {
    const a = command.args;
    if (command.command === "moveTo") {
      currentX = a[0];
      currentY = a[1];
      commands.push(`${a[0].toFixed(2)} ${a[1].toFixed(2)} m`);
    } else if (command.command === "lineTo") {
      currentX = a[0];
      currentY = a[1];
      commands.push(`${a[0].toFixed(2)} ${a[1].toFixed(2)} l`);
    } else if (command.command === "quadraticCurveTo") {
      const [qx, qy, ex, ey] = a;
      const c1x = currentX + (2 / 3) * (qx - currentX);
      const c1y = currentY + (2 / 3) * (qy - currentY);
      const c2x = ex + (2 / 3) * (qx - ex);
      const c2y = ey + (2 / 3) * (qy - ey);
      commands.push(`${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${ex.toFixed(2)} ${ey.toFixed(2)} c`);
      currentX = ex;
      currentY = ey;
    } else if (command.command === "cubicCurveTo") {
      commands.push(`${a[0].toFixed(2)} ${a[1].toFixed(2)} ${a[2].toFixed(2)} ${a[3].toFixed(2)} ${a[4].toFixed(2)} ${a[5].toFixed(2)} c`);
      currentX = a[4];
      currentY = a[5];
    } else if (command.command === "closePath") {
      commands.push("h");
    }
  }
  return commands.join(" ");
}

function makeObjectStore(): PdfObjectStore {
  const objects: Array<string | null> = [null];
  return {
    objects,
    reserve() {
      objects.push(null);
      return objects.length - 1;
    },
    set(id, value) {
      objects[id] = value;
    },
    add(value) {
      objects.push(value);
      return objects.length - 1;
    },
  };
}

function drawLatin(font: PdfFont, text: string, x: number, y: number, size: number, color = "0.08 0.11 0.16"): { content: string; width: number } {
  if (!text) return { content: "", width: 0 };
  const layout = font.layout(text);
  const scale = size / font.unitsPerEm;
  let cursor = x;
  const commands = [`${color} rg`];
  for (let index = 0; index < layout.glyphs.length; index += 1) {
    const glyph = layout.glyphs[index];
    const position = layout.positions[index] ?? { xAdvance: glyph.advanceWidth, xOffset: 0, yOffset: 0 };
    const xOffset = position.xOffset * scale;
    const yOffset = position.yOffset * scale;
    commands.push(`q ${scale.toFixed(6)} 0 0 ${scale.toFixed(6)} ${(cursor + xOffset).toFixed(2)} ${(y + yOffset).toFixed(2)} cm ${pathToPdf(glyph.path)} f Q`);
    cursor += position.xAdvance * scale;
  }
  return { content: commands.join("\n"), width: cursor - x };
}

function drawArabic(font: PdfFont, text: string, rightX: number, y: number, size: number, color = "0.08 0.11 0.16"): string {
  if (!text) return "";
  const layout = font.layout(text);
  const scale = size / font.unitsPerEm;
  const commands = [`${color} rg`];
  const totalWidth = layout.positions.reduce((sum, position) => sum + position.xAdvance, 0) * scale;
  let cursor = rightX - totalWidth;
  for (let index = 0; index < layout.glyphs.length; index += 1) {
    const glyph = layout.glyphs[index];
    const position = layout.positions[index] ?? { xAdvance: glyph.advanceWidth, xOffset: 0, yOffset: 0 };
    const advance = position.xAdvance * scale;
    const xOffset = position.xOffset * scale;
    const yOffset = position.yOffset * scale;
    commands.push(`q ${scale.toFixed(6)} 0 0 ${scale.toFixed(6)} ${(cursor + xOffset).toFixed(2)} ${(y + yOffset).toFixed(2)} cm ${pathToPdf(glyph.path)} f Q`);
    cursor += advance;
  }
  return commands.join("\n");
}

function drawMixedRtl(fontArabic: PdfFont, fontLatin: PdfFont, text: string, rightX: number, y: number, size: number, color = "0.08 0.11 0.16"): string {
  if (!hasArabic(text)) return pdfText(text, size, rightX - Math.min(480, text.length * size * 0.5), y, "/F1", color);
  const runs: Array<{ rtl: boolean; text: string }> = [];
  let current = "";
  let currentRtl = false;
  for (const character of text) {
    const rtl = isArabicCodePoint(character.codePointAt(0) ?? 0);
    if (current && rtl !== currentRtl) { runs.push({ rtl: currentRtl, text: current }); current = ""; }
    currentRtl = rtl;
    current += character;
  }
  if (current) runs.push({ rtl: currentRtl, text: current });
  let cursor = rightX;
  const commands: string[] = [];
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (run.rtl) {
      const layout = fontArabic.layout(run.text);
      const scale = size / fontArabic.unitsPerEm;
      const width = layout.positions.reduce((sum, position) => sum + position.xAdvance, 0) * scale;
      commands.push(drawArabic(fontArabic, run.text, cursor, y, size, color));
      cursor -= width;
    } else {
      const latinLayout = fontLatin.layout(run.text);
      const latinScale = size / fontLatin.unitsPerEm;
      const latinWidth = latinLayout.positions.reduce((sum, position) => sum + position.xAdvance, 0) * latinScale;
      const rendered = drawLatin(fontLatin, run.text, cursor - latinWidth, y, size, color);
      cursor -= latinWidth;
      commands.push(rendered.content);
    }
  }
  return commands.join("\n");
}

function drawBidiCell(fontArabic: PdfFont, fontLatin: PdfFont, text: string, x: number, y: number, width: number, size: number): string {
  if (!hasArabic(text)) return pdfText(text, size, x + 4, y, "/F1");
  return drawMixedRtl(fontArabic, fontLatin, text, x + width - 4, y, size);
}

function formatReportDate(value: string | undefined): string {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function buildPdfDocument(store: PdfObjectStore, pages: string[]): Buffer {
  const helveticaFontId = store.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const catalogId = store.add("PLACEHOLDER");
  const pagesId = store.add("PLACEHOLDER");
  const infoId = store.add("<< /Producer (Zephyx Mail) /Title (Enterprise Security Center Report) >>");
  const pageIds: number[] = [];
  for (const content of pages) {
    const contentId = store.add(`<< /Length ${Buffer.byteLength(content, "binary")} >>\nstream\n${content}\nendstream`);
    pageIds.push(store.add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${helveticaFontId} 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  store.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  store.set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  let pdf = "%PDF-1.4\n%\xFF\xFF\xFF\xFF\n";
  const offsets: number[] = [0];
  for (let id = 1; id < store.objects.length; id += 1) {
    const object = store.objects[id];
    if (object === null) throw new Error(`Unresolved PDF object ${id}`);
    offsets[id] = Buffer.byteLength(pdf, "binary");
    pdf += `${id} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, "binary");
  pdf += `xref\n0 ${store.objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < store.objects.length; id += 1) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${store.objects.length} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "binary");
}

export async function securityPdf(userId: string, organizationId: string): Promise<Buffer> {
  const summary = await getSecuritySummary(userId, organizationId);
  const incidents = await listIncidents(userId, organizationId);
  const auditLogs = await listAuditLogs(userId, organizationId);
  const userIds = [...new Set(auditLogs.map((log) => log.userId).filter((id): id is string => Boolean(id)))];
  const users = userIds.length
    ? await db.select({ id: usersTable.id, email: usersTable.email, firstName: usersTable.firstName, lastName: usersTable.lastName, displayName: usersTable.displayName })
      .from(usersTable)
      .where(inArray(usersTable.id, userIds))
    : [];
  const userMap = new Map(users.map((user) => [user.id, auditUserLabel(user)]));

  return renderSecurityPdf(summary, incidents, auditLogs, userMap);
}

export async function renderSecurityPdf(
  summary: Awaited<ReturnType<typeof getSecuritySummary>>,
  incidents: Awaited<ReturnType<typeof listIncidents>>,
  auditLogs: Awaited<ReturnType<typeof listAuditLogs>>,
  userMap: Map<string, string>,
): Promise<Buffer> {
  const { createRequire } = await import("node:module");
  const { fileURLToPath } = await import("node:url");
  const localRequire = createRequire(import.meta.url);
  // `vendor/` and `assets/` are resolved relative to the running file. In the esbuild bundle that is dist/, so
  // build.mjs copies both folders there. fontkit's own runtime dependencies must also be installed for the api-server.
  let arabicFont: PdfFont;
  let latinFont: PdfFont;
  try {
    const fontkit = localRequire("./vendor/fontkit/main.cjs") as PdfFontkit;
    const arabicFontPath = fileURLToPath(new URL("./assets/NotoSansArabic-Regular.ttf", import.meta.url));
    const latinFontPath = fileURLToPath(new URL("./assets/DejaVuSans.ttf", import.meta.url));
    arabicFont = fontkit.openSync(arabicFontPath);
    latinFont = fontkit.openSync(latinFontPath);
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : "unknown", errorMessage: error instanceof Error ? error.message : String(error) },
      "Security PDF font engine could not be loaded (vendor/assets missing from the build output, or fontkit dependencies not installed)",
    );
    throw Object.assign(new Error("PDF export is temporarily unavailable"), { statusCode: 503 });
  }
  const store = makeObjectStore();
  const pages: string[] = [];
  const header = (english: string, arabic: string, continued = false): string[] => [
    "q",
    pdfRect(0, 790, 595, 52, "0.05 0.10 0.18"),
    pdfText("Zephyx Mail", 16, 40, 817, "/F1", "1 1 1"),
    pdfText("Enterprise Security Center", 9, 40, 802, "/F1", "0.82 0.88 0.96"),
    drawArabic(arabicFont, "مركز أمان المؤسسة", 555, 816, 12, "1 1 1"),
    pdfText(english + (continued ? " — continued" : ""), 18, 40, 754),
    drawArabic(arabicFont, arabic, 555, 737, 10, "0.30 0.35 0.42"),
  ];

  let page: string[] = header("Enterprise Security Report", "تقرير أمان المؤسسة");
  page.push(pdfRect(40, 642, 515, 72));
  const organizationName = summary.organization?.name || "Not configured";
  if (hasArabic(organizationName)) page.push(drawMixedRtl(arabicFont, latinFont, organizationName, 540, 688, 16));
  else page.push(pdfText(organizationName, 16, 54, 688));
  page.push(drawArabic(arabicFont, "المؤسسة", 540, 672, 9, "0.30 0.35 0.42"));
  page.push(pdfText(`Generated: ${formatReportDate(summary.generatedAt)}`, 8, 54, 654));
  page.push(drawArabic(arabicFont, "تم إنشاء التقرير", 540, 656, 8, "0.30 0.35 0.42"));

  page.push(pdfText("Security Overview", 13, 40, 612));
  page.push(drawArabic(arabicFont, "نظرة عامة على الأمان", 555, 596, 11));
  const metrics: Array<[string, string]> = [
    ["Members", String(summary.members ?? "No data")],
    ["Analyzed messages", String(summary.analyzedMessages ?? "No data")],
    ["Average risk score", String(summary.averageSpamScore ?? "No data")],
    ["Open incidents", String(summary.openIncidents ?? "No data")],
    ["Critical incidents", String(summary.criticalIncidents ?? "No data")],
    ["AI phishing", summary.aiPhishing?.enabled ? "Enabled" : "Not configured"],
  ];
  metrics.forEach(([label, value], index) => {
    const col = index % 3;
    const row = Math.floor(index / 3);
    const x = 40 + col * 172;
    const y = 520 - row * 62;
    page.push(pdfRect(x, y, 160, 48));
    page.push(pdfText(label, 7, x + 9, y + 30));
    page.push(pdfText(value, 10, x + 9, y + 14));
  });

  page.push(pdfText("Risk Distribution", 13, 40, 386));
  page.push(drawArabic(arabicFont, "توزيع مستوى المخاطر", 555, 370, 10));
  page.push(pdfText(`Safe: ${summary.riskSummary?.safe ?? "No data"}    Suspicious: ${summary.riskSummary?.suspicious ?? "No data"}    Dangerous: ${summary.riskSummary?.dangerous ?? "No data"}    Blocked: ${summary.riskSummary?.blocked ?? "No data"}`, 8, 40, 350));

  page.push(pdfText("Security Alerts", 13, 40, 314));
  page.push(drawArabic(arabicFont, "تنبيهات الأمان", 555, 298, 10));
  if (!incidents.length) {
    page.push(pdfText("No events", 9, 40, 278));
    page.push(drawArabic(arabicFont, "لا توجد أحداث", 555, 278, 9, "0.30 0.35 0.42"));
  } else {
    incidents.slice(0, 8).forEach((incident, index) => {
      const y = 274 - index * 23;
      const prefix = `${String(incident.severity || "info").toUpperCase()} — `;
      const suffix = ` — ${incident.status}`;
      if (hasArabic(incident.title || "")) {
        page.push(pdfText(prefix, 8, 40, y));
        page.push(drawArabic(arabicFont, incident.title, 555, y + 1, 8));
        page.push(pdfText(suffix, 7, 42, y - 10, "/F1", "0.35 0.39 0.45"));
      } else {
        page.push(pdfText(`${prefix}${incident.title} — ${incident.status}`, 8, 40, y));
      }
    });
  }
  page.push(pdfText(`Audit events available: ${auditLogs.length}`, 7, 40, 54));
  page.push(drawArabic(arabicFont, `أحداث التدقيق المتاحة: ${auditLogs.length}`, 555, 40, 7, "0.30 0.35 0.42"));
  page.push("Q");
  pages.push(page.join("\n"));

  const widths = [82, 92, 105, 88, 92, 56];
  const headersAr = ["التاريخ والوقت", "المستخدم", "الإجراء", "المورد", "الجهاز", "الحالة"];
  const headersEn = ["Date & Time", "User", "Action", "Resource", "IP / Device", "Status"];
  let auditPage: string[] = header("Audit Log", "سجل التدقيق");
  auditPage.push(pdfRect(40, 676, 515, 42, "0.94 0.96 0.98"));
  let x = 40;
  headersAr.forEach((headerText, index) => {
    auditPage.push(drawMixedRtl(arabicFont, latinFont, headerText, x + widths[index] - 4, 696, 7));
    auditPage.push(pdfText(headersEn[index], 5.5, x + 4, 682, "/F1", "0.35 0.39 0.45"));
    x += widths[index];
  });

  if (!auditLogs.length) {
    auditPage.push(pdfText("No data", 9, 40, 648));
    auditPage.push(drawArabic(arabicFont, "لا توجد بيانات", 555, 648, 9, "0.30 0.35 0.42"));
  } else {
    let y = 650;
    for (const log of auditLogs) {
      if (y < 58) {
        auditPage.push(pdfText("Continued on next page", 7, 40, 34, "/F1", "0.35 0.39 0.45"));
        pages.push(auditPage.join("\n"));
        auditPage = header("Audit Log", "سجل التدقيق", true);
        auditPage.push(pdfRect(40, 676, 515, 42, "0.94 0.96 0.98"));
        x = 40;
        headersAr.forEach((headerText, index) => {
          auditPage.push(drawMixedRtl(arabicFont, latinFont, headerText, x + widths[index] - 4, 696, 7));
          auditPage.push(pdfText(headersEn[index], 5.5, x + 4, 682, "/F1", "0.35 0.39 0.45"));
          x += widths[index];
        });
        y = 650;
      }
      const row = [
        formatReportDate(log.createdAt).replace(" UTC", ""),
        log.userId ? (userMap.get(log.userId) ?? "Unknown user") : "System",
        log.action || "—",
        `${log.targetType || "—"}${log.targetId ? ` / ${log.targetId}` : ""}`,
        auditDeviceLabel(log.metadata, log.ipHash),
        log.success ? "Success" : "Failed",
      ];
      x = 40;
      row.forEach((value, index) => {
        auditPage.push(drawBidiCell(arabicFont, latinFont, value, x, y, widths[index], 6.2));
        x += widths[index];
      });
      auditPage.push(pdfLine(40, y - 9, 555, y - 9));
      y -= 27;
    }
    auditPage.push(pdfText("All available audit events are included in the CSV export.", 7, 40, 34, "/F1", "0.35 0.39 0.45"));
    auditPage.push(drawMixedRtl(arabicFont, latinFont, "تم تضمين جميع أحداث التدقيق المتاحة في ملف CSV.", 555, 22, 7, "0.35 0.39 0.45"));
  }
  auditPage.push("Q");
  pages.push(auditPage.join("\n"));

  return buildPdfDocument(store, pages);
}
