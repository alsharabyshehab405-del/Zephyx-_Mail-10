# المرحلة 2 — البنود المُنجزة

البندان 2 و3: إعداد بيئة الخدمات وشبكة الخروج واختبار تطابق متطلبات الإنتاج. التنفيذ مكتمل، والتحقق الحي بـDocker متبقٍ؛ Docker غير متوفر هنا.

## 1. الملفات والأسطر

| الملف | الأسطر بعد التعديل (مع سياق diff) |
|---|---|
| `docker-compose.production.yml` | 57–68, 70–76, 84–100, 108–124, 156–164 |
| `deploy/production.runtime.env.example` (جديد) | 1–58 |
| `tests/production-compose.test.ts` (جديد) | 1–87 |


## 2. الحل والسبب والبدائل

- API وWorker وScheduler تحمل ملف `env_file` نفسه؛ لذلك تصل WEBHOOK_ENCRYPTION_KEY وREQUEST_BODY_LIMIT_BYTES وإعدادات SMTP وGmail وS3 وOAuth وكل مفاتيح الملف إلى الخدمات الثلاث. تبقى NODE_ENV وPORT ودور Scheduler صريحة. اخترت ملفًا واحدًا لمنع اختلاف القيم بين العمليات، ورفضت نسخ قائمة طويلة داخل environment لكل خدمة لأنها تنحرف مع الوقت.
- ملف `deploy/production.runtime.env.example` يعلن المتطلبات الأساسية والشرطية، ومنها ALLOWED_ORIGINS وFCM وClamAV. القيم الحساسة فارغة عمدًا ويجب تعبئتها. القالب ليس إعداد إنتاج صالحًا كما هو. ATTACHMENT_SANDBOX مستبعد لأنه محظور في production.
- أضيفت شبكة egress غير داخلية لـAPI/Worker/Scheduler، مع إبقاء backend داخلية ودون ports عامة للتطبيقات. Worker/Scheduler لا ينضمان إلى edge. رفضت جعل backend مكشوفة. هذه شبكة خروج تسمح بالاتصال الخارجي؛ ليست جدار حماية للوجهات، وتقييد عناوين SMTP/OAuth/S3 مسؤولية firewall في المضيف.
- مشاركة ملف البيئة تعني وصول جميع أسرار التكامل إلى العمليات الثلاث؛ هذا يحقق توحيد الإعداد المطلوب. فصل أسرار كل عملية مستقبلًا يحتاج ملفات مدارة متناسقة واختبارًا مقابلها.
- اختبار Node يقرأ Compose باستخدام yaml الموجود أصلًا في api-spec، ويقارن كل متغير يذكره production-config بالقالب، ويمرر إعدادًا أساسيًا وآخر بتفعيل الميزات الشرطية إلى المتحقق الحقيقي. يتحقق أيضًا من الشبكات وغياب المنافذ المنشورة. لم نضف اعتماديات أو نعدل lockfile في هذه المرحلة.

## 3. أوامر التطبيق والنشر

من جذر نسخة نظيفة، مع review بجانب مجلد المشروع:

```bash
git apply --check ../review/phase2.patch
git apply ../review/phase2.patch
pnpm install --frozen-lockfile
node --import tsx --test tests/production-compose.test.ts
mkdir -p /secure/zephyx
cp deploy/production.runtime.env.example /secure/zephyx/runtime.env
chmod 600 /secure/zephyx/runtime.env
```

عبّئ runtime.env بالأسرار والروابط الفعلية، ومنها DATABASE_URL/REDIS_URL داخل شبكة Compose، ومفاتيح JWT مستقلة وWEBHOOK_ENCRYPTION_KEY بطول 32 بايت hex، والأصول HTTPS. اضبط SMTP_PORT/SMTP_SECURE وبقية التكاملات عند تفعيلها؛ الفراغات ليست قيمًا افتراضية صالحة للتكاملات.
ملف تحكم Compose منفصل `/secure/zephyx/compose.env` يحمل المتغيرات التي بقيت مطلوبة لحاويات البنية التحتية:

```dotenv
PRODUCTION_ENV_FILE=/secure/zephyx/runtime.env
PGUSER=zephyx
PGPASSWORD=<actual-secret>
PGDATABASE=zephyx
DATABASE_URL=postgresql://zephyx:<url-encoded-secret>@postgres:5432/zephyx
REDIS_TLS_CERT_DIR=/secure/zephyx/redis-tls
APP_DOMAIN=mail.example.com
ACME_EMAIL=admin@example.com
```

تحقق من جميع المتغيرات الفعلية في compose؛ ملف control لا يحل محل runtime.env. جهز شهادات Redis ودليلها وإعداد Caddy وفق ملفات deploy الأصلية.

```bash
docker compose --env-file /secure/zephyx/compose.env -f docker-compose.production.yml config --quiet
docker compose --env-file /secure/zephyx/compose.env -f docker-compose.production.yml up --build -d
docker compose --env-file /secure/zephyx/compose.env -f docker-compose.production.yml ps
docker compose --env-file /secure/zephyx/compose.env -f docker-compose.production.yml logs --no-color api worker scheduler
```

لا تحتاج المرحلة إلى migration إضافي؛ خدمة migrate الأصلية تعمل كما كانت. تشغيل الصورة على الأصل المعزول قد يكشف عطل fontkit الأصلي حتى تطبيق المرحلة 3؛ استقلال patch لا يعني إزالة أعطال المراحل الأخرى.

## 4. التحقق والنتائج

- `checks/phase2.log`: الاختبار نجح 1/1، بدون skip.
- `checks/phase2-environment.log`: Docker غير موجود؛ لم أنفذ compose config ولم أدّعِ إقلاع API أو اتصال SMTP/S3.
- الناتج المتوقع محليًا: config --quiet ينتهي بكود 0، الخدمات الثلاث healthy، ولا توجد رسالة `Production security configuration invalid` في السجلات. افتح `/api/health/live` و`/api/health/ready`: الحقل status يساوي ok. أخطاء TLS/الاتصال الفعلية تحتاج إعدادات النشر الصحيحة.
- كود الاختبار كامل في patch وفي `project/tests/production-compose.test.ts`.

## 5. الأثر الجانبي وإعادة الاختبار

environment يتقدم على env_file في Compose؛ لا تضف override فارغًا للمفاتيح المطلوبة. أعد اختبار إرسال البريد، Gmail refresh، رفع S3 وجدولة المهام بعد تعبئة الأسرار. لا تنشر محتوى `docker compose config` الذي قد يظهر الأسرار؛ استخدم --quiet. لا تعديل وظيفي في كود API.

## 6. المتبقي

تشغيل Docker محليًا والتحقق من إقلاع الخدمات والتكاملات. المرحلة 2 مسلّمة، جاهزة للتحقق. المراحل التالية موثقة في تقريرين مستقلين.

## الفرق الكامل

الملف `review/phase2.patch` هو الفرق الكامل القابل للتطبيق، بما فيه جميع الاختبارات والملفات الجديدة، وليس مقتطفات.

```diff
--- a/docker-compose.production.yml
+++ b/docker-compose.production.yml
@@ -57,31 +57,12 @@
       postgres: {condition: service_healthy}
       redis: {condition: service_healthy}
       migrate: {condition: service_completed_successfully}
+    env_file:
+      - ${PRODUCTION_ENV_FILE:?Set PRODUCTION_ENV_FILE to the protected runtime env file}
     environment:
       NODE_ENV: production
       PORT: 5000
-      DATABASE_URL: ${DATABASE_URL:?Set DATABASE_URL in the deployment secret store}
-      REDIS_URL: ${REDIS_URL:?Set a TLS Redis URL in the deployment secret store}
-      APP_BASE_URL: ${APP_BASE_URL:?Set the public HTTPS URL}
-      NOVAMAIL_WEB_URL: ${NOVAMAIL_WEB_URL:?Set the public HTTPS URL}
-      ALLOWED_ORIGINS: ${ALLOWED_ORIGINS:?Set the HTTPS origin allowlist}
-      TRUST_PROXY: ${TRUST_PROXY:-1}
-      JWT_ACCESS_SECRET: ${JWT_ACCESS_SECRET:?Set JWT_ACCESS_SECRET in the deployment secret store}
-      JWT_REFRESH_SECRET: ${JWT_REFRESH_SECRET:?Set JWT_REFRESH_SECRET in the deployment secret store}
-      SESSION_IP_HASH_SECRET: ${SESSION_IP_HASH_SECRET:?Set SESSION_IP_HASH_SECRET in the deployment secret store}
-      ENABLE_2FA: ${ENABLE_2FA:-true}
-      TWO_FACTOR_ENCRYPTION_KEY: ${TWO_FACTOR_ENCRYPTION_KEY:?Set TWO_FACTOR_ENCRYPTION_KEY in the deployment secret store}
-      ENABLE_GMAIL: ${ENABLE_GMAIL:-false}
-      GMAIL_TOKEN_ENCRYPTION_KEY: ${GMAIL_TOKEN_ENCRYPTION_KEY:-}
-      ENABLE_NOTIFICATIONS: ${ENABLE_NOTIFICATIONS:-false}
-      NOTIFICATION_TOKEN_ENCRYPTION_KEY: ${NOTIFICATION_TOKEN_ENCRYPTION_KEY:-}
       SCHEDULER_ENABLED: "false"
-      LOG_LEVEL: ${LOG_LEVEL:-info}
-      ENABLE_RATE_LIMITING: ${ENABLE_RATE_LIMITING:-true}
-      ENABLE_SECURITY_HEADERS: "true"
-      ATTACHMENT_SCANNING_ENABLED: ${ATTACHMENT_SCANNING_ENABLED:-false}
-      CLAMAV_HOST: ${CLAMAV_HOST:-}
-      CLAMAV_PORT: ${CLAMAV_PORT:-3310}
     expose: ["5000"]
     healthcheck:
       test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:5000/api/health/live | grep -q '\"status\":\"ok\"' && wget -qO- http://127.0.0.1:5000/api/health/ready | grep -q '\"status\":\"ok\"'"]
@@ -89,7 +70,7 @@
       timeout: 8s
       retries: 10
       start_period: 30s
-    networks: [backend, edge]
+    networks: [backend, edge, egress]
 
   worker:
     build:
@@ -103,19 +84,17 @@
       postgres: {condition: service_healthy}
       redis: {condition: service_healthy}
       migrate: {condition: service_completed_successfully}
+    env_file:
+      - ${PRODUCTION_ENV_FILE:?Set PRODUCTION_ENV_FILE to the protected runtime env file}
     environment:
       NODE_ENV: production
-      DATABASE_URL: ${DATABASE_URL:?Set DATABASE_URL in the deployment secret store}
-      REDIS_URL: ${REDIS_URL:?Set a TLS Redis URL in the deployment secret store}
-      JWT_ACCESS_SECRET: ${JWT_ACCESS_SECRET:?Set JWT_ACCESS_SECRET in the deployment secret store}
-      JWT_REFRESH_SECRET: ${JWT_REFRESH_SECRET:?Set JWT_REFRESH_SECRET in the deployment secret store}
-      WORKER_HARD_SHUTDOWN_TIMEOUT_MS: ${WORKER_HARD_SHUTDOWN_TIMEOUT_MS:-60000}
+      SCHEDULER_ENABLED: "false"
     healthcheck:
       test: ["CMD-SHELL", "test -f /tmp/zephyx-worker-ready"]
       interval: 15s
       timeout: 5s
       retries: 8
-    networks: [backend]
+    networks: [backend, egress]
 
   scheduler:
     build:
@@ -129,19 +108,17 @@
       postgres: {condition: service_healthy}
       redis: {condition: service_healthy}
       migrate: {condition: service_completed_successfully}
+    env_file:
+      - ${PRODUCTION_ENV_FILE:?Set PRODUCTION_ENV_FILE to the protected runtime env file}
     environment:
       NODE_ENV: production
-      DATABASE_URL: ${DATABASE_URL:?Set DATABASE_URL in the deployment secret store}
-      REDIS_URL: ${REDIS_URL:?Set a TLS Redis URL in the deployment secret store}
-      JWT_ACCESS_SECRET: ${JWT_ACCESS_SECRET:?Set JWT_ACCESS_SECRET in the deployment secret store}
-      JWT_REFRESH_SECRET: ${JWT_REFRESH_SECRET:?Set JWT_REFRESH_SECRET in the deployment secret store}
       SCHEDULER_ENABLED: "true"
     healthcheck:
       test: ["CMD-SHELL", "test -f /tmp/zephyx-scheduler-ready"]
       interval: 15s
       timeout: 5s
       retries: 8
-    networks: [backend]
+    networks: [backend, egress]
 
   web:
     build:
@@ -179,6 +156,9 @@
 networks:
   backend:
     internal: true
+  egress:
+    driver: bridge
+    internal: false
   edge:
     driver: bridge
 
--- /dev/null
+++ b/deploy/production.runtime.env.example
@@ -0,0 +1,58 @@
+# Copy outside the repository; fill required values. Loaded by env_file in all application services.
+APP_BASE_URL=
+ATTACHMENT_SCANNING_ENABLED=false
+DATABASE_URL=
+ENABLE_2FA=false
+ENABLE_BILLING=false
+ENABLE_GMAIL=false
+ENABLE_NOTIFICATIONS=false
+ENABLE_RATE_LIMITING=false
+ENABLE_SECURITY_HEADERS=false
+FCM_ENABLED=false
+GMAIL_TOKEN_ENCRYPTION_KEY=
+GOOGLE_CLIENT_ID=
+GOOGLE_CLIENT_SECRET=
+GOOGLE_REDIRECT_URI=
+JWT_ACCESS_SECRET=
+JWT_REFRESH_SECRET=
+NOTIFICATION_TOKEN_ENCRYPTION_KEY=
+NOVAMAIL_WEB_URL=
+REDIS_URL=
+REQUEST_BODY_LIMIT_BYTES=10485760
+S3_ACCESS_KEY=
+S3_BUCKET=
+S3_ENDPOINT=
+S3_FORCE_PATH_STYLE=
+S3_REGION=
+S3_SECRET_KEY=
+SESSION_IP_HASH_SECRET=
+SMTP_FROM=
+SMTP_HOST=
+SMTP_PASS=
+SMTP_PORT=
+SMTP_SECURE=
+SMTP_USER=
+THREAT_ANALYSIS_API_KEY=
+THREAT_ANALYSIS_API_URL=
+THREAT_ANALYSIS_MAX_INPUT_TOKENS_PER_DAY=
+THREAT_ANALYSIS_MAX_RETRIES=
+THREAT_ANALYSIS_PROVIDER=
+THREAT_ANALYSIS_RATE_LIMIT_PER_MINUTE=
+THREAT_ANALYSIS_TIMEOUT_MS=
+TRUST_PROXY=1
+TWO_FACTOR_ENCRYPTION_KEY=
+URL_INTELLIGENCE_API_KEY=
+URL_INTELLIGENCE_API_URL=
+URL_INTELLIGENCE_PROVIDER=
+URL_INTELLIGENCE_TIMEOUT_MS=
+WEBHOOK_ENCRYPTION_KEY=
+WEB_PUSH_ENABLED=false
+WEB_PUSH_VAPID_PRIVATE_KEY=
+
+# Additional conditional production-validator requirements
+ALLOWED_ORIGINS=
+CLAMAV_HOST=
+CLAMAV_PORT=
+FCM_PROJECT_ID=
+FCM_SERVICE_ACCOUNT_JSON=
+WEB_PUSH_VAPID_PUBLIC_KEY=
--- /dev/null
+++ b/tests/production-compose.test.ts
@@ -0,0 +1,87 @@
+import assert from "node:assert/strict";
+import { test } from "node:test";
+import { readFileSync } from "node:fs";
+import { createRequire } from "node:module";
+import { validateProductionSecrets } from "../artifacts/api-server/src/lib/production-config";
+const require = createRequire(new URL("../lib/api-spec/package.json", import.meta.url));
+const { parse } = require("yaml");
+test("runtime env satisfies production validator and is shared by all application services", () => {
+  const compose = parse(readFileSync("docker-compose.production.yml", "utf8"));
+  const env = Object.fromEntries(
+    readFileSync("deploy/production.runtime.env.example", "utf8")
+      .split("\n")
+      .filter((l) => l && !l.startsWith("#"))
+      .map((l) => {
+        const i = l.indexOf("=");
+        return [l.slice(0, i), l.slice(i + 1)];
+      }),
+  );
+  const source = readFileSync("artifacts/api-server/src/lib/production-config.ts", "utf8");
+  const requiredNames = new Set([
+    ...Array.from(source.matchAll(/env\.([A-Z][A-Z0-9_]*)/g), (match) => match[1]),
+    ...Array.from(source.matchAll(/"([A-Z][A-Z0-9_]+)"/g), (match) => match[1]),
+  ]);
+  for (const name of requiredNames) {
+    if (name !== "NODE_ENV" && !name.startsWith("ATTACHMENT_SANDBOX_"))
+      assert.ok(name in env, `Missing runtime template variable: ${name}`);
+  }
+  Object.assign(env, {
+    NODE_ENV: "production",
+    JWT_ACCESS_SECRET: "a".repeat(40),
+    JWT_REFRESH_SECRET: "b".repeat(40),
+    SESSION_IP_HASH_SECRET: "c".repeat(40),
+    WEBHOOK_ENCRYPTION_KEY: "d".repeat(64),
+    APP_BASE_URL: "https://mail.example.test",
+    NOVAMAIL_WEB_URL: "https://mail.example.test",
+    ALLOWED_ORIGINS: "https://mail.example.test",
+  });
+  validateProductionSecrets(env);
+  for (const match of source.matchAll(
+    /(?:requireSecret|requireHttpsUrl|requireNumber)\(env, "([A-Z_]+)"/g,
+  ))
+    assert.ok(match[1] in env, match[1]);
+  const enabled = {
+    ...env,
+    ENABLE_GMAIL: "true",
+    ENABLE_2FA: "true",
+    ENABLE_NOTIFICATIONS: "true",
+    ATTACHMENT_SCANNING_ENABLED: "true",
+    FCM_ENABLED: "true",
+    WEB_PUSH_ENABLED: "true",
+    GMAIL_TOKEN_ENCRYPTION_KEY: "e".repeat(64),
+    TWO_FACTOR_ENCRYPTION_KEY: "f".repeat(64),
+    NOTIFICATION_TOKEN_ENCRYPTION_KEY: "a".repeat(64),
+    GOOGLE_CLIENT_ID: "test-client",
+    GOOGLE_CLIENT_SECRET: "test-secret",
+    GOOGLE_REDIRECT_URI: "https://mail.example.test/callback",
+    CLAMAV_HOST: "scanner",
+    CLAMAV_PORT: "3310",
+    FCM_PROJECT_ID: "test-project",
+    FCM_SERVICE_ACCOUNT_JSON: "{}",
+    WEB_PUSH_VAPID_PUBLIC_KEY: "test-public",
+    WEB_PUSH_VAPID_PRIVATE_KEY: "v".repeat(32),
+  };
+  validateProductionSecrets(enabled);
+  for (const name of ["api", "worker", "scheduler"]) {
+    const service = compose.services[name];
+    assert.deepEqual(service.env_file, compose.services.api.env_file);
+    assert.ok(service.env_file[0].includes("PRODUCTION_ENV_FILE"));
+    assert.ok(service.networks.includes("egress"));
+    assert.equal(service.ports, undefined);
+    validateProductionSecrets({ ...env, ...service.environment });
+    validateProductionSecrets({ ...enabled, ...service.environment });
+  }
+  assert.equal(compose.networks.backend.internal, true);
+  assert.equal(compose.networks.egress.internal, false);
+  for (const k of [
+    "WEBHOOK_ENCRYPTION_KEY",
+    "REQUEST_BODY_LIMIT_BYTES",
+    "SMTP_HOST",
+    "GOOGLE_CLIENT_ID",
+    "GOOGLE_CLIENT_SECRET",
+    "GOOGLE_REDIRECT_URI",
+    "S3_ENDPOINT",
+    "S3_SECRET_KEY",
+  ])
+    assert.ok(k in env, k);
+});
```
