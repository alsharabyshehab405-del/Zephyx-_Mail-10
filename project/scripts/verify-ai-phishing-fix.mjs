/** Offline, dependency-free verification for the AI phishing availability regression. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const relative = (name) => path.join(root, name);
const source = readFileSync(relative("artifacts/api-server/src/modules/security/ai-phishing.service.ts"), "utf8");
const ast = ts.createSourceFile("ai-phishing.service.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
assert.equal(ast.parseDiagnostics.length, 0, "AI phishing service parses correctly");
function isolatedFunction(name, args) {
  const node = ast.statements.find((item) => ts.isFunctionDeclaration(item) && item.name?.text === name);
  assert.ok(node, `function ${name} found`);
  const js = ts.transpileModule(node.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function(...Object.keys(args), `${js}\nreturn ${name};`)(...Object.values(args));
}
const unavailable = isolatedFunction("notConfiguredResult", { threatAnalysisProviderStatus: () => ({ state: "CONFIGURED", provider: "test-provider", model: "test-model" }) });
const consent = unavailable("email", "user", "org", "organization_consent_required");
const provider = unavailable("email", "user", "org", "provider_not_configured");
assert.equal(consent.verdict, "not_configured");
assert.equal(provider.verdict, "not_configured");
assert.equal(consent.riskScore, null);
assert.equal(provider.riskScore, null);
assert.equal(consent.reasons[0].code, "organization_consent_required");
assert.equal(provider.reasons[0].code, "provider_not_configured");
assert.equal(consent.provider, "none", "no provider information is exposed before organization consent");
const rowToResult = isolatedFunction("resultFromRow", {});
const row = { id: "id", emailId: "email", organizationId: "org", userId: "user", riskScore: 0, verdict: "not_configured", reasons: [], evidence: [], recommendedAction: "", provider: "none", model: null, analysisVersion: "v1", analyzedAt: new Date("2026-11-20T00:00:00Z") };
assert.equal(rowToResult(row).riskScore, null, "legacy database sentinel 0 is never exposed for an unperformed check");
assert.equal(rowToResult({ ...row, verdict: "safe" }).riskScore, 0, "a genuine analyzed 0 score remains 0");
assert.match(source, /notConfiguredResult\(emailId, userId, organizationId, "organization_consent_required"\)/);
assert.match(source, /notConfiguredResult\(emailId, userId, organizationId, "provider_not_configured"\)/);
const frontend = readFileSync(relative("artifacts/novamail-web/src/components/email-detail.tsx"), "utf8");
assert.match(frontend, /aiPhishing\.verdict === "not_configured" \|\| aiPhishing\.riskScore === null/);
assert.match(frontend, /aiPhishingNotAnalyzed/);
const engine = readFileSync(relative("artifacts/api-server/src/modules/security/security-engine.service.ts"), "utf8");
assert.match(engine, /ai\?\.verdict === "not_configured" \? null/);
const api = readFileSync(relative("lib/api-spec/openapi.yaml"), "utf8");
assert.match(api, /riskScore: \{ type: \[integer, "null"\], minimum: 0, maximum: 100 \}/);
for (const name of [
  "artifacts/api-server/src/modules/security/ai-phishing.service.ts",
  "artifacts/api-server/src/modules/security/security-engine.service.ts",
  "artifacts/api-server/src/modules/security/ai-phishing.integration.test.ts",
  "artifacts/api-server/src/modules/security/threat-analysis-provider.ts",
  "artifacts/api-server/src/modules/security/threat-analysis-provider.test.ts",
  "artifacts/api-server/src/modules/enterprise/enterprise.service.ts",
  "artifacts/novamail-web/src/components/email-detail.tsx",
  "artifacts/novamail-web/src/lib/feature-api.ts",
  "lib/api-zod/src/generated/api.ts",
  "lib/api-zod/src/generated/types/aiPhishingAnalysis.ts",
  "lib/api-client-react/src/generated/api.schemas.ts",
]) {
  const filename = relative(name);
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const result = ts.createSourceFile(name, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true, kind);
  assert.equal(result.parseDiagnostics.length, 0, `TS/TSX syntax: ${name}`);
}
const localesDir = relative("artifacts/novamail-web/src/locales");
let count = 0;
for (const locale of readdirSync(localesDir, { withFileTypes: true }).filter((item) => item.isDirectory())) {
  const messages = JSON.parse(readFileSync(path.join(localesDir, locale.name, "email.json"), "utf8"));
  for (const key of ["aiPhishingConsentMissing", "aiPhishingProviderMissing", "aiPhishingNotAnalyzed"]) assert.ok(messages[key], `${locale.name}: ${key}`);
  count++;
}
console.log(`PASS: Distinct consent/provider codes, unavailable/successful score semantics, UI contract, OpenAPI, 11 TS/TSX syntax checks, ${count} locales`);
