/** Offline localization regression checks; no DB, network, or real emails. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const ts = require("typescript");
function loadPureTs(rel) {
  const source = fs.readFileSync(path.join(base, rel), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("exports", js)(exports);
  return exports;
}
const { localizeAiPhishingForDisplay } = loadPureTs("artifacts/novamail-web/src/lib/ai-phishing-localization.ts");
const { normalizeThreatLocale, localizedSafeAction, THREAT_LOCALE_NAMES } = loadPureTs("artifacts/api-server/src/modules/security/ai-phishing-locale.ts");
const locales = Object.keys(THREAT_LOCALE_NAMES);
assert.equal(locales.length, 15);
const old = { verdict: "safe", riskScore: 0, analysisVersion: "v1", recommendedAction: "You can continue normally.", reasons: [{ code: "credential_request", label: "Requests credentials" }, { code: "some_old_custom_code", label: "Some unique English AI phrase" }], evidence: [{ type: "sender", summary: "Sender domain matches Microsoft" }], provider: "gemini" };
const fresh = { ...old, analysisVersion: "v2.ar", reasons: [{ code: "custom", label: "المرسل يطابق النطاق الرسمي" }], evidence: [{ type: "domain", summary: "النطاق الرسمي متطابق" }] };
let calls = 0;
const savedFetch = globalThis.fetch;
globalThis.fetch = () => { calls++; throw new Error("Unexpected Gemini/network call"); };
try {
  for (const locale of locales) {
    const strings = JSON.parse(fs.readFileSync(path.join(base, `artifacts/novamail-web/src/locales/${locale}/email.json`), "utf8"));
    const t = (key) => { const translation = strings[key.replace(/^email\./, "")]; assert.equal(typeof translation, "string", `Missing ${key} in ${locale}`); return translation; };
    const legacy = localizeAiPhishingForDisplay(old, locale, t);
    assert.equal(legacy.legacyView, true);
    assert.equal(legacy.reasons[0], t("email.aiPhishingSignalCredentialRequest"));
    assert.equal(legacy.reasons[1], t("email.aiPhishingLegacyReason"));
    assert.equal(legacy.evidence[0], t("email.aiPhishingEvidenceSender"));
    assert.equal(legacy.recommendedAction, t("email.aiPhishingActionSafe"));
    assert.equal(legacy.originalReasons[1], "Some unique English AI phrase");
    assert.equal(legacy.originalEvidence[0], "Sender domain matches Microsoft");
    assert.equal(localizedSafeAction(locale, "dangerous").length > 4, true);
    assert.equal(normalizeThreatLocale(locale), locale);
    const view = localizeAiPhishingForDisplay(fresh, locale, t);
    assert.equal(view.legacyView, locale !== "ar");
    if (locale === "ar") { assert.equal(view.reasons[0], "المرسل يطابق النطاق الرسمي"); assert.equal(view.evidence[0], "النطاق الرسمي متطابق"); }
    else { assert.equal(view.reasons[0], t("email.aiPhishingLegacyReason")); }
    const unavailable = localizeAiPhishingForDisplay({ ...old, verdict: "not_configured" }, locale, t);
    assert.equal(unavailable.recommendedAction, "");
    assert.equal(unavailable.reasons.length, 0);
  }
  assert.equal(calls, 0);
  const component = fs.readFileSync(path.join(base, "artifacts/novamail-web/src/components/email-detail.tsx"), "utf8");
  assert.match(component, /localizeAiPhishingForDisplay\(aiPhishing, locale, t\)/);
  assert.match(component, /getAiPhishingAnalysis\(email\.id\)/);
  assert.match(component, /\}, \[email\?\.id, email\?\.aiSummary\]\)/);
  console.log(`PASS: ${locales.length} locales; legacy summaries; preserved originals; verdict actions; no Gemini requests on locale switching`);
} finally { globalThis.fetch = savedFetch; }
