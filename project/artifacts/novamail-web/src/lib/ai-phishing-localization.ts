/** Pure, offline presentation for stored AI phishing analyses. No fetch / model calls. */
import type { AiPhishingResult } from "./feature-api";
import type { Locale } from "./i18n-config";

type Translate = (key: string) => string;

const SIGNAL_CODES: Readonly<Record<string, string>> = {
  credential_request: "aiPhishingSignalCredentialRequest",
  urgent_action: "aiPhishingSignalUrgentAction",
  financial_lure: "aiPhishingSignalFinancialLure",
  marketing_language: "aiPhishingSignalMarketingLanguage",
  excessive_punctuation: "aiPhishingSignalExcessivePunctuation",
  many_links: "aiPhishingSignalManyLinks",
  suspicious_links: "aiPhishingSignalSuspiciousLinks",
};

const SENDER_CODES: Readonly<Record<string, string>> = {
  display_name_domain_mismatch: "aiPhishingEvidenceSender",
  reply_to_domain_mismatch: "aiPhishingEvidenceSender",
  brand_using_consumer_mail_domain: "aiPhishingEvidenceSender",
};

export function localizeAiPhishingForDisplay(analysis: AiPhishingResult, locale: Locale, t: Translate) {
  // Reports created by the new flow record their source language without any DB migration.
  // Older v1 reports have no verifiable locale and must not be treated as a faithful translation.
  const storedLocale = analysis.analysisVersion.match(/^v2\.(en|ar|es|fr|de|pt|it|tr|ru|zh-CN|ja|ko|hi|id|ur)$/)?.[1];
  const directLocaleMatch = storedLocale === locale;
  const legacyView = analysis.verdict !== "not_configured" && !directLocaleMatch;

  const reasons = analysis.reasons.map((reason) => {
    const known = SIGNAL_CODES[reason.code];
    if (known) return t(`email.${known}`);
    return directLocaleMatch ? reason.label : t("email.aiPhishingLegacyReason");
  });
  const evidence = analysis.evidence.map((item) => {
    // Locally derived evidence can contain untranslated signal codes even in new reports.
    if (SENDER_CODES[item.summary]) return t(`email.${SENDER_CODES[item.summary]}`);
    if (item.type === "link" && /:\s*(?:[a-z_]+(?:,\s*[a-z_]+)*)$/.test(item.summary)) return t("email.aiPhishingEvidenceLink");
    if (directLocaleMatch) return item.summary;
    if (item.type === "link" || item.type === "url") return t("email.aiPhishingEvidenceLink");
    if (item.type === "sender" || item.type === "domain") return t("email.aiPhishingEvidenceSender");
    return t("email.aiPhishingLegacyEvidence");
  });

  // Security-sensitive recommendations always use vetted local strings, not untrusted AI prose.
  const actionKey = analysis.verdict === "safe" ? "aiPhishingActionSafe" :
    analysis.verdict === "suspicious" ? "aiPhishingActionSuspicious" : "aiPhishingActionDangerous";
  return {
    reasons: analysis.verdict === "not_configured" ? [] : reasons,
    evidence: analysis.verdict === "not_configured" ? [] : evidence,
    recommendedAction: analysis.verdict === "not_configured" ? "" : t(`email.${actionKey}`),
    legacyView,
    // Source text stays available for audit. Never claim that arbitrary old prose was translated.
    originalReasons: analysis.reasons.map((item) => item.label),
    originalEvidence: analysis.evidence.map((item) => item.summary),
    originalAction: analysis.recommendedAction,
  };
}
