import { afterEach, describe, expect, it, vi } from "vitest";
import { getThreatAnalysisProvider, threatAnalysisProviderConfigForTests, threatAnalysisProviderStatus } from "./threat-analysis-provider.js";

const input = {
  subject: "Urgent account review",
  senderEmail: "a***@example.test",
  senderName: "Microsoft Support",
  senderDomain: "example.test",
  redactedBodyText: "[redacted-email] Please review the link.",
  links: [{ url: "https://example.test/login", host: "example.test", reasons: ["login_path"] }],
  impersonationSignals: ["display_name_domain_mismatch"],
  locale: "en",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ThreatAnalysisProvider", () => {
  it("stays NOT_CONFIGURED without a complete approved provider configuration", () => {
    expect(getThreatAnalysisProvider({})).toBeNull();
    expect(threatAnalysisProviderStatus({})).toEqual({ state: "NOT_CONFIGURED", provider: null, model: null });
  });

  it("rejects an external non-HTTPS endpoint", () => {
    expect(threatAnalysisProviderConfigForTests({ THREAT_ANALYSIS_PROVIDER: "test", THREAT_ANALYSIS_API_URL: "http://provider.example.test", THREAT_ANALYSIS_API_KEY: "test-key" })).toBeNull();
  });

  it("parses structured output and never includes attachment data in the request", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      expect(body).toContain("display_name_domain_mismatch");
      expect(body).not.toContain("attachment-secret");
      expect(body).not.toContain("raw-private-body");
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ riskScore: 84, verdict: "dangerous", reasons: [{ code: "impersonation", label: "The sender identity does not match the domain." }], evidence: [{ type: "sender", summary: "Display name/domain mismatch." }], recommendedAction: "Do not use the link." }) } }], usage: { prompt_tokens: 123, completion_tokens: 41 } }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = getThreatAnalysisProvider({ NODE_ENV: "test", THREAT_ANALYSIS_PROVIDER: "approved-test-provider", THREAT_ANALYSIS_API_URL: "https://provider.example.test/analyze", THREAT_ANALYSIS_API_KEY: "test-key", THREAT_ANALYSIS_MODEL: "test-model" });
    expect(provider).not.toBeNull();
    const result = await provider!.analyze(input);
    expect(result.verdict).toBe("dangerous");
    expect(result.riskScore).toBe(84);
    expect(result.inputTokens).toBe(123);
    expect(result.outputTokens).toBe(41);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not send unsupported temperature to GPT-5-family Chat Completions models", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const requestBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      expect(requestBody.model).toBe("gpt-5.4-mini");
      expect(requestBody).not.toHaveProperty("temperature");
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ riskScore: 3, verdict: "safe", reasons: [], evidence: [], recommendedAction: "Continue normally." }) } }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = getThreatAnalysisProvider({ NODE_ENV: "test", THREAT_ANALYSIS_PROVIDER: "approved-test-provider", THREAT_ANALYSIS_API_URL: "https://provider.example.test/v1/chat/completions", THREAT_ANALYSIS_API_KEY: "test-key", THREAT_ANALYSIS_MODEL: "gpt-5.4-mini", THREAT_ANALYSIS_MAX_RETRIES: "0" });
    const result = await provider!.analyze(input);
    expect(result.riskScore).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("defaults to the tested Gemini 3.5 Flash-Lite model when no model secret is specified", () => {
    const config = threatAnalysisProviderConfigForTests({
      THREAT_ANALYSIS_PROVIDER: "gemini",
      THREAT_ANALYSIS_API_URL: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      GEMINI_API_KEY: "gemini-test-key",
    });
    expect(config?.model).toBe("gemini-3.5-flash-lite");
  });

  it("uses the existing Gemini secret only for the pinned Google endpoint", () => {
    const config = threatAnalysisProviderConfigForTests({
      NODE_ENV: "test", THREAT_ANALYSIS_PROVIDER: "gemini",
      THREAT_ANALYSIS_API_URL: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      GEMINI_API_KEY: "gemini-test-key", THREAT_ANALYSIS_API_KEY: "openai-must-not-be-used",
      THREAT_ANALYSIS_MODEL: "gemini-3.5-flash-lite",
    });
    expect(config?.name).toBe("gemini");
    expect(config?.model).toBe("gemini-3.5-flash-lite");
    expect(config?.apiKey).toBe("gemini-test-key");
    expect(config?.maxRetries).toBe(0);
    expect(threatAnalysisProviderConfigForTests({
      THREAT_ANALYSIS_PROVIDER: "gemini",
      THREAT_ANALYSIS_API_URL: "https://example.com/steal-key",
      GEMINI_API_KEY: "gemini-test-key",
      THREAT_ANALYSIS_MODEL: "gemini-3.5-flash-lite",
    })).toBeNull();
    expect(threatAnalysisProviderConfigForTests({
      THREAT_ANALYSIS_PROVIDER: "gemini",
      THREAT_ANALYSIS_API_URL: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      THREAT_ANALYSIS_API_KEY: "openai-test-key",
    })).toBeNull();
  });

  it("keeps Gemini requests structured and routes only to Google using synthetic redacted input", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer gemini-test-key");
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      expect(body.model).toBe("gemini-3.5-flash-lite");
      expect(body.max_tokens).toBe(700);
      expect(body).not.toHaveProperty("max_completion_tokens");
      expect(body.response_format).toEqual({ type: "json_object" });
      expect(JSON.stringify(body)).not.toContain("attachment-secret");
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ riskScore: 25, verdict: "suspicious", reasons: [], evidence: [], recommendedAction: "Verify independently." }) } }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = getThreatAnalysisProvider({
      THREAT_ANALYSIS_PROVIDER: "gemini",
      THREAT_ANALYSIS_API_URL: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      GEMINI_API_KEY: "gemini-test-key",
      THREAT_ANALYSIS_MODEL: "gemini-3.5-flash-lite",
    });
    const result = await provider!.analyze(input);
    expect(result.riskScore).toBe(25);
    expect(result.verdict).toBe("suspicious");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails closed at the provider boundary when the endpoint times out or rejects", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network failure"); }));
    const provider = getThreatAnalysisProvider({ NODE_ENV: "test", THREAT_ANALYSIS_PROVIDER: "approved-test-provider", THREAT_ANALYSIS_API_URL: "https://provider.example.test/analyze", THREAT_ANALYSIS_API_KEY: "test-key" });
    await expect(provider!.analyze(input)).rejects.toThrow();
  });
});
