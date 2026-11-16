import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { validateProductionSecrets } from "../artifacts/api-server/src/lib/production-config";
const require = createRequire(new URL("../lib/api-spec/package.json", import.meta.url));
const { parse } = require("yaml");
test("runtime env satisfies production validator and is shared by all application services", () => {
  const compose = parse(readFileSync("docker-compose.production.yml", "utf8"));
  const env = Object.fromEntries(
    readFileSync("deploy/production.runtime.env.example", "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i), l.slice(i + 1)];
      }),
  );
  const source = readFileSync("artifacts/api-server/src/lib/production-config.ts", "utf8");
  const requiredNames = new Set([
    ...Array.from(source.matchAll(/env\.([A-Z][A-Z0-9_]*)/g), (match) => match[1]),
    ...Array.from(source.matchAll(/"([A-Z][A-Z0-9_]+)"/g), (match) => match[1]),
  ]);
  for (const name of requiredNames) {
    if (name !== "NODE_ENV" && !name.startsWith("ATTACHMENT_SANDBOX_"))
      assert.ok(name in env, `Missing runtime template variable: ${name}`);
  }
  Object.assign(env, {
    NODE_ENV: "production",
    JWT_ACCESS_SECRET: "a".repeat(40),
    JWT_REFRESH_SECRET: "b".repeat(40),
    SESSION_IP_HASH_SECRET: "c".repeat(40),
    WEBHOOK_ENCRYPTION_KEY: "d".repeat(64),
    APP_BASE_URL: "https://mail.example.test",
    NOVAMAIL_WEB_URL: "https://mail.example.test",
    ALLOWED_ORIGINS: "https://mail.example.test",
  });
  validateProductionSecrets(env);
  for (const match of source.matchAll(
    /(?:requireSecret|requireHttpsUrl|requireNumber)\(env, "([A-Z_]+)"/g,
  ))
    assert.ok(match[1] in env, match[1]);
  const enabled = {
    ...env,
    ENABLE_GMAIL: "true",
    ENABLE_2FA: "true",
    ENABLE_NOTIFICATIONS: "true",
    ATTACHMENT_SCANNING_ENABLED: "true",
    FCM_ENABLED: "true",
    WEB_PUSH_ENABLED: "true",
    GMAIL_TOKEN_ENCRYPTION_KEY: "e".repeat(64),
    TWO_FACTOR_ENCRYPTION_KEY: "f".repeat(64),
    NOTIFICATION_TOKEN_ENCRYPTION_KEY: "a".repeat(64),
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
    GOOGLE_REDIRECT_URI: "https://mail.example.test/callback",
    CLAMAV_HOST: "scanner",
    CLAMAV_PORT: "3310",
    FCM_PROJECT_ID: "test-project",
    FCM_SERVICE_ACCOUNT_JSON: "{}",
    WEB_PUSH_VAPID_PUBLIC_KEY: "test-public",
    WEB_PUSH_VAPID_PRIVATE_KEY: "v".repeat(32),
  };
  validateProductionSecrets(enabled);
  for (const name of ["api", "worker", "scheduler"]) {
    const service = compose.services[name];
    assert.deepEqual(service.env_file, compose.services.api.env_file);
    assert.ok(service.env_file[0].includes("PRODUCTION_ENV_FILE"));
    assert.ok(service.networks.includes("egress"));
    assert.equal(service.ports, undefined);
    validateProductionSecrets({ ...env, ...service.environment });
    validateProductionSecrets({ ...enabled, ...service.environment });
  }
  assert.equal(compose.networks.backend.internal, true);
  assert.equal(compose.networks.egress.internal, false);
  for (const k of [
    "WEBHOOK_ENCRYPTION_KEY",
    "REQUEST_BODY_LIMIT_BYTES",
    "SMTP_HOST",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REDIRECT_URI",
    "S3_ENDPOINT",
    "S3_SECRET_KEY",
  ])
    assert.ok(k in env, k);
});
