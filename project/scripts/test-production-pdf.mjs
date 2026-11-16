import process from "node:process";
import console from "node:console";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";
const { renderSecurityPdf } = await import("../artifacts/api-server/dist/pdf-renderer.mjs");
const pdf = await renderSecurityPdf(
  {
    organization: { name: "مؤسسة الاختبار" },
    generatedAt: "2026-11-16T00:00:00Z",
    members: 2,
    analyzedMessages: 10,
    averageSpamScore: 0,
    openIncidents: 0,
    criticalIncidents: 0,
    riskSummary: { safe: 10, suspicious: 0, dangerous: 0, blocked: 0 },
  },
  [],
  [],
  new Map(),
);
assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
assert.ok(pdf.length > 1000);
await mkdir("test-output", { recursive: true });
await writeFile("test-output/security-arabic.pdf", pdf);
console.log(
  "PASS actual production PDF renderer:",
  pdf.length,
  "bytes; SHA256",
  createHash("sha256").update(pdf).digest("hex"),
);
process.exit(0);
