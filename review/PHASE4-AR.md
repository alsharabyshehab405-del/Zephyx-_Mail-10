# المرحلة 4 — البنود المُنجزة

البنود 8 و9 و10: حماية آخر مدير، حجز ذري للحصة، واجتياز تنظيف اليتيم بمؤشر ثابت. التعديل مكتمل وفحص الأنواع/البناء ناجح؛ اختبارات التنافس الحية مرفقة لكنها لم تُشغّل لغياب PostgreSQL هنا.

## 1. الملفات والأسطر

| الملف | الأسطر بعد التعديل (مع سياق diff) |
|---|---|
| `artifacts/api-server/src/modules/admin/admin.service.ts` | 1–4, 109–155 |
| `artifacts/api-server/src/modules/emails/attachments.service.ts` | 1–5, 153–187, 192–199, 227–232, 241–288 |
| `artifacts/api-server/src/lib/serializable-transaction.ts` (جديد) | 1–22 |
| `artifacts/api-server/src/phase4-concurrency.node-test.ts` (جديد) | 1–178 |


## 2. الحل والبدائل

- آخر مدير: قراءة الهدف، عد المديرين النشطين الآخرين وتحديث الحساب داخل معاملة SERIALIZABLE واحدة. helper يعيد المحاولة عند SQLSTATE 40001 أو 40P01 فقط، بحد أقصى أربع محاولات. المحاولة المتأخرة ترى المدير المتبقي وترفض تعطيله/خفضه بـ409. لا توجد عمليات خارجية داخل callback المعاد؛ إبطال refresh tokens يبقى بعد نجاح المعاملة كما كان. رفضت count ثم update منفصلين، وقفل الهدف وحده، لأن طلبين لهدفين مختلفين يمكنهما إزالة آخر مديرين معًا.
- الحصة: معاملة READ COMMITTED تأخذ pg_advisory_xact_lock بمفتاح مشتق من المنظمة (أو المستخدم الشخصي)، ثم تقرأ المجموع وتتحقق وتكتب الكائن والبيانات الوصفية قبل commit. المجموع والـinsert حجز ذري تحت القفل المشترك عبر جميع عمليات الخدمة؛ لا عداد إضافي قابل للانحراف. التصادم النظري في hash لا يسمح بتجاوز الحصة، بل يؤخر نطاقًا غير مرتبط. الطلب المنتظر يقرأ snapshot جديدة بعد حصوله على القفل. رفضت mutex داخل الذاكرة لأنه لا يحمي عدة workers، ورفضت فصل check عن insert.
- فحص الملف والفيروسات قبل القفل لتقصير مدة احتجازه. التخزين داخل المعاملة يضمن عدم رد النجاح قبل تثبيت metadata؛ فشل المعاملة بعد كتابة الكائن ينظفه. وجود كائن خارجي عابر قبل commit ممكن، لكنه غير متاح عبر metadata. لا يمكن توفير معاملة موزعة حقيقية بين PostgreSQL وS3؛ انهيار العملية قد يترك كائنًا بلا metadata كما في المسار الأصلي.
- تنظيف اليتيم: cutoff ثابت لكل دورة، ترتيب ID تصاعدي، cursor من آخر ID حتى عند تخطي مرفق مستخدم، صفحات 50 حتى نهاية الدورة. هذا يمنع أول 50 مرفقًا مستخدمًا من حجب اليتيم اللاحق. رفضت OFFSET لأنه يتأثر بالحذف، ورفضت LIMIT بلا ترتيب. force للاختبار يتجاوز مهلة التشغيل فقط، دون تغيير cutoff أو سياسة الحذف.
- لا اعتماديات جديدة ولا تغييرات schema أو migration مطلوبة. كل الملفات الأربعة خاصة بالمرحلة 4؛ لا اعتماد على ملفات المرحلة 1 أو 2 أو 3.

## 3. أوامر التطبيق والتحقق الحي

```bash
git apply --check ../review/phase4.patch
git apply ../review/phase4.patch
pnpm install --frozen-lockfile
```

اختبار قاعدة البيانات يستخدم قاعدة اختبار فارغة مع مخطط المشروع؛ يرفض قاعدة فيها مستخدمون قبل إضافة fixtures، ويحذف صفوفه فقط. شغّل PostgreSQL 16 في بيئتك (مثال محلي اختياري):

```bash
docker run --name zephyx-phase4-db -e POSTGRES_USER=zephyx_test -e POSTGRES_PASSWORD=local-test-only -e POSTGRES_DB=zephyx_phase4_test -p 127.0.0.1:55432:5432 -d postgres:16-alpine
export TEST_DATABASE_URL='postgresql://zephyx_test:local-test-only@127.0.0.1:55432/zephyx_phase4_test'
export DATABASE_URL="$TEST_DATABASE_URL"
# انتظر نجاح هذا الأمر قبل المتابعة:
docker exec zephyx-phase4-db pg_isready -U zephyx_test -d zephyx_phase4_test
pnpm run db:generate
pnpm run db:migrate:deploy
PHASE4_ALLOW_DB_TESTS=true node --import tsx --test artifacts/api-server/src/phase4-concurrency.node-test.ts
```

النتيجة المطلوبة: أربع اختبارات فرعية ناجحة، دون skip. لا تستخدم قاعدة بيانات حقيقية. لا تُنفذ seed الذي ينشئ مستخدمين قبل هذا الاختبار.

## 4. ما تثبته الاختبارات

1. طلبا خفض رتبة مديرين متوازيان: اتصال ثالث يمسك قفل جدول users، والاختبار ينتظر ظهور اثنين من طالبي الأقفال في pg_locks قبل تحريرهما. يتوقع نجاحًا واحدًا و409 واحدًا وبقاء مدير نشط واحد.
2. تحميلان شخصيان متوازيان، كل ملف 6 bytes والحصة10: قفل خارجي مؤقت يثبت انتظار الاثنين، ثم نجاح واحد و413 واحد واستخدام نهائي6.
3. نفس الاختبار لمنظمة واحدة عبر مالكين مختلفين؛ يثبت أن قفل المنظمة لا ينقسم حسب المستخدم.
4. 51 مرفقًا قديمًا مرتبًا: أول50 مستخدمة برسالة، والأخير يتيم؛ يبقى50 ويُحذف الأخير رغم امتلاء الصفحة الأولى بمراجع.

اختبارات التزامن تستدعي service الحقيقي واتصالات PostgreSQL حقيقية، وليس محاكاة count أو in-memory database. التخزين/فحص الفيروسات يستخدمان موفري test الأصليين؛ هذا لا يختبر S3 أو ClamAV الفعليين. اسم `.node-test.ts` يمنع جمع اختبار Node ضمن Vitest بالخطأ. الكود كامل في patch والمشروع.

`checks/phase4-concurrency.log`: skipped 1، pass 0، بسبب غياب TEST_DATABASE_URL. لم أشغّل PostgreSQL، ولم أدّعِ نجاح التنافس الحي. `checks/phase4-typecheck.log` ناجح و`checks/phase4-lint.log` دون مخالفات للملفات الأربعة، و`checks/all-phases-verify.log` ناجح.
في عزل المرحلة4 وحدها قد يظهر TS2322 الأصلي حتى تطبيق المرحلة3؛ لا تضف إصلاح المرحلة3 إلى phase4.patch لإخفائه.

## 5. الأثر الجانبي وإعادة الاختبار

SERIALIZABLE قد يعيد المحاولة ويزيد زمن تحديث الإدارة؛ بعد استنفاد المحاولات ينتشر خطأ قاعدة البيانات بدل السماح بعملية غير آمنة. قفل الحصة يحتجز اتصالًا خلال كتابة الملف، فيسلسل تحميلات نفس النطاق؛ راقب مدة S3 وحجم pool. أي مسار مستقبلي يزيد metadata أو حجم المرفق يجب أن يستخدم نفس بروتوكول القفل. التنظيف يمر على كل الصفحات، فتزداد مدة دورته بحسب الحجم؛ المرفقات القديمة التي تضاف أثناء الاجتياز قد تنتظر الدورة القادمة. سباق إضافة مرجع جديد مع حذف يتيم موجود أصلًا ليس ضمن هذا الإصلاح؛ أعد اختبار إرسال/حذف الرسائل والمرفقات تحت الحمل.

## 6. المتبقي

تشغيل الاختبارات الحية أعلاه في بيئتك ثم التحقق والقبول النهائي. المرحلة 4 مسلّمة، جاهزة للتحقق مع قيد PostgreSQL المعلن.

## الفرق الكامل

الملف `review/phase4.patch` هو الفرق الكامل القابل للتطبيق، بما فيه جميع الاختبارات والملفات الجديدة، وليس مقتطفات.

```diff
--- a/artifacts/api-server/src/modules/admin/admin.service.ts
+++ b/artifacts/api-server/src/modules/admin/admin.service.ts
@@ -1,3 +1,4 @@
+import { withSerializableTransaction } from "../../lib/serializable-transaction.js";
 import { prisma } from "../../lib/prisma.js";
 import { eq, ilike, or, count, and, gte, ne, sql } from "drizzle-orm";
 import { db } from "@workspace/db";
@@ -108,44 +109,47 @@
   userId: string,
   dto: { role?: "user" | "admin"; isActive?: boolean },
 ) {
-  // Never let an update remove the last active administrator (demotion or deactivation, including self-lockout):
-  // nobody would be left who can manage users, and recovery would need direct database access.
-  if (dto.role === "user" || dto.isActive === false) {
-    const [target] = await db
-      .select({ role: usersTable.role, isActive: usersTable.isActive })
-      .from(usersTable)
-      .where(eq(usersTable.id, userId))
-      .limit(1);
-
-    if (target?.role === "admin" && target.isActive) {
-      const [{ otherAdmins }] = await db
-        .select({ otherAdmins: count() })
+  const user = await withSerializableTransaction(async (tx) => {
+    // Never let an update remove the last active administrator (demotion or deactivation, including self-lockout):
+    // nobody would be left who can manage users, and recovery would need direct database access.
+    if (dto.role === "user" || dto.isActive === false) {
+      const [target] = await tx
+        .select({ role: usersTable.role, isActive: usersTable.isActive })
         .from(usersTable)
-        .where(and(eq(usersTable.role, "admin"), eq(usersTable.isActive, true), ne(usersTable.id, userId)));
-
-      if (Number(otherAdmins) === 0) {
-        throw Object.assign(new Error("At least one active administrator must remain"), { statusCode: 409 });
+        .where(eq(usersTable.id, userId))
+        .limit(1);
+
+      if (target?.role === "admin" && target.isActive) {
+        const [{ otherAdmins }] = await tx
+          .select({ otherAdmins: count() })
+          .from(usersTable)
+          .where(and(eq(usersTable.role, "admin"), eq(usersTable.isActive, true), ne(usersTable.id, userId)));
+
+        if (Number(otherAdmins) === 0) {
+          throw Object.assign(new Error("At least one active administrator must remain"), { statusCode: 409 });
+        }
       }
     }
-  }
-
-  const [user] = await db
-    .update(usersTable)
-    .set({ ...dto, updatedAt: new Date() })
-    .where(eq(usersTable.id, userId))
-    .returning({
-      id: usersTable.id,
-      email: usersTable.email,
-      firstName: usersTable.firstName,
-      lastName: usersTable.lastName,
-      displayName: usersTable.displayName,
-      role: usersTable.role,
-      isActive: usersTable.isActive,
-      createdAt: usersTable.createdAt,
-      lastLoginAt: usersTable.lastLoginAt,
-    });
-
-  if (!user) throw Object.assign(new Error("User not found"), { statusCode: 404 });
+
+    const [user] = await tx
+      .update(usersTable)
+      .set({ ...dto, updatedAt: new Date() })
+      .where(eq(usersTable.id, userId))
+      .returning({
+        id: usersTable.id,
+        email: usersTable.email,
+        firstName: usersTable.firstName,
+        lastName: usersTable.lastName,
+        displayName: usersTable.displayName,
+        role: usersTable.role,
+        isActive: usersTable.isActive,
+        createdAt: usersTable.createdAt,
+        lastLoginAt: usersTable.lastLoginAt,
+      });
+
+    if (!user) throw Object.assign(new Error("User not found"), { statusCode: 404 });
+    return user;
+  });
 
   // Role changes and account activation changes are security-sensitive.
   // Revoke existing sessions so old access/refresh credentials cannot
--- a/artifacts/api-server/src/modules/emails/attachments.service.ts
+++ b/artifacts/api-server/src/modules/emails/attachments.service.ts
@@ -1,5 +1,5 @@
 import { createHash, randomUUID } from "node:crypto";
-import { and, eq, sql } from "drizzle-orm";
+import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
 import {
   db,
   emailAttachmentObjectsTable,
@@ -153,30 +153,35 @@
   throw attachmentError("Attachment not found", 404);
 }
 
-async function cleanupStaleOrphanedAttachments(): Promise<void> {
+export async function cleanupStaleOrphanedAttachments(force = false): Promise<void> {
   const now = Date.now();
-  if (now - lastOrphanCleanupAt < 60 * 60 * 1000) return;
+  if (!force && now - lastOrphanCleanupAt < 60 * 60 * 1000) return;
   lastOrphanCleanupAt = now;
-
-  const staleRecords = await db
-    .select()
-    .from(emailAttachmentObjectsTable)
-    .where(sql`${emailAttachmentObjectsTable.createdAt} < now() - interval '24 hours'`)
-    .limit(50);
-
-  for (const record of staleRecords) {
-    if (await anyEmailReferencesAttachment(attachmentUrl(record.id))) continue;
-
-    try {
-      await deleteAttachmentObject(record.storageKey);
-      await db
-        .delete(emailAttachmentObjectsTable)
-        .where(eq(emailAttachmentObjectsTable.id, record.id));
-    } catch (error) {
-      logger.warn(
-        { err: error, attachmentId: record.id },
-        "Could not remove a stale orphan attachment object",
-      );
+  const cutoff = new Date(now - 24 * 60 * 60 * 1000);
+  let cursor: string | undefined;
+
+  for (;;) {
+    const staleRecords = await db
+      .select()
+      .from(emailAttachmentObjectsTable)
+      .where(and(
+        lt(emailAttachmentObjectsTable.createdAt, cutoff),
+        cursor === undefined ? undefined : gt(emailAttachmentObjectsTable.id, cursor),
+      ))
+      .orderBy(asc(emailAttachmentObjectsTable.id))
+      .limit(50);
+    if (staleRecords.length === 0) return;
+
+    for (const record of staleRecords) {
+      // Advance even for referenced objects, so they cannot starve later pages.
+      cursor = record.id;
+      if (await anyEmailReferencesAttachment(attachmentUrl(record.id))) continue;
+      try {
+        await deleteAttachmentObject(record.storageKey);
+        await db.delete(emailAttachmentObjectsTable).where(eq(emailAttachmentObjectsTable.id, record.id));
+      } catch (error) {
+        logger.warn({ err: error, attachmentId: record.id }, "Could not remove a stale orphan attachment object");
+      }
     }
   }
 }
@@ -187,8 +192,8 @@
   });
 }
 
-export async function getAttachmentStorageQuota(ownerUserId: string, organizationId = "personal") {
-  const [row] = await db
+export async function getAttachmentStorageQuota(ownerUserId: string, organizationId = "personal", executor: Pick<typeof db, "select"> = db) {
+  const [row] = await executor
     .select({ usedBytes: sql<string>`COALESCE(SUM(${emailAttachmentObjectsTable.size}), 0)` })
     .from(emailAttachmentObjectsTable)
     .where(organizationId === "personal" ? and(eq(emailAttachmentObjectsTable.ownerUserId, ownerUserId), eq(emailAttachmentObjectsTable.organizationId, "personal")) : eq(emailAttachmentObjectsTable.organizationId, organizationId));
@@ -222,11 +227,6 @@
     throw attachmentError("Attachment exceeds the 25 MB limit", 413);
   }
 
-  const quota = await getAttachmentStorageQuota(options.ownerUserId, options.organizationId ?? "personal");
-  if (quota.quotaBytes !== null && quota.usedBytes + size > quota.quotaBytes) {
-    throw attachmentError("Storage quota exceeded", 413);
-  }
-
   const detectedMimeType = assertSafeAttachment(options.contents, options.mimeType, options.filename);
   const scanStatus = await scanAttachment(options.contents, options.filename);
   const scannedAt = new Date();
@@ -241,34 +241,48 @@
   const mimeType = detectedMimeType;
   const checksumSha256 = createHash("sha256").update(options.contents).digest("hex");
 
-  await writeAttachmentObject(storageKey, options.contents);
-
+  let objectWritten = false;
   try {
-    const [record] = await db
-      .insert(emailAttachmentObjectsTable)
-      .values({
-        id,
-        ownerUserId: options.ownerUserId,
-        organizationId: options.organizationId ?? "personal",
-        storageKey,
-        filename,
-        mimeType,
-        size,
-        checksumSha256,
-        scanStatus,
-        scanEngine: attachmentScannerName(),
-        scannedAt,
-      })
-      .returning();
-
-    if (!record) {
-      throw attachmentError("Attachment metadata could not be created", 500);
-    }
+    const record = await db.transaction(async (tx) => {
+      const organizationId = options.organizationId ?? "personal";
+      const scope = JSON.stringify(organizationId === "personal"
+        ? ["attachment-quota", organizationId, options.ownerUserId]
+        : ["attachment-quota", organizationId]);
+      // All API/worker processes share this transaction-scoped PostgreSQL lock.
+      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`);
+      const quota = await getAttachmentStorageQuota(options.ownerUserId, organizationId, tx);
+      if (quota.quotaBytes !== null && quota.usedBytes + size > quota.quotaBytes) {
+        throw attachmentError("Storage quota exceeded", 413);
+      }
+      await writeAttachmentObject(storageKey, options.contents);
+      objectWritten = true;
+      const [created] = await tx
+        .insert(emailAttachmentObjectsTable)
+        .values({
+          id,
+          ownerUserId: options.ownerUserId,
+          organizationId: options.organizationId ?? "personal",
+          storageKey,
+          filename,
+          mimeType,
+          size,
+          checksumSha256,
+          scanStatus,
+          scanEngine: attachmentScannerName(),
+          scannedAt,
+        })
+        .returning();
+
+      if (!created) {
+        throw attachmentError("Attachment metadata could not be created", 500);
+      }
+      return created;
+    }, { isolationLevel: "read committed" });
 
     scheduleOrphanCleanup();
     return toEmailAttachment(record);
   } catch (error) {
-    await deleteAttachmentObject(storageKey).catch((cleanupError) => {
+    if (objectWritten) await deleteAttachmentObject(storageKey).catch((cleanupError) => {
       logger.warn(
         { err: cleanupError, attachmentId: id },
         "Could not roll back an attachment object after metadata failure",
--- /dev/null
+++ b/artifacts/api-server/src/lib/serializable-transaction.ts
@@ -0,0 +1,22 @@
+import { db } from "@workspace/db";
+
+type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
+
+function isSerializationFailure(error: unknown): boolean {
+  if (!error || typeof error !== "object") return false;
+  if ("code" in error && (error.code === "40001" || error.code === "40P01")) return true;
+  return "cause" in error && error.cause !== error && isSerializationFailure(error.cause);
+}
+
+// Callbacks must contain database work only: a failed attempt can run again.
+export async function withSerializableTransaction<T>(
+  work: (tx: Transaction) => Promise<T>,
+): Promise<T> {
+  for (let attempt = 0; ; attempt += 1) {
+    try {
+      return await db.transaction(work, { isolationLevel: "serializable" });
+    } catch (error) {
+      if (attempt >= 3 || !isSerializationFailure(error)) throw error;
+    }
+  }
+}
--- /dev/null
+++ b/artifacts/api-server/src/phase4-concurrency.node-test.ts
@@ -0,0 +1,178 @@
+import assert from "node:assert/strict";
+import { randomUUID } from "node:crypto";
+import { setTimeout as delay } from "node:timers/promises";
+import { test } from "node:test";
+
+const databaseUrl = process.env.TEST_DATABASE_URL;
+
+test(
+  "phase 4: real PostgreSQL concurrency and cursor traversal",
+  {
+    skip: !databaseUrl ? "TEST_DATABASE_URL is absent; live PostgreSQL tests were NOT run" : false,
+    timeout: 60_000,
+  },
+  async (t) => {
+    assert.equal(
+      process.env.PHASE4_ALLOW_DB_TESTS,
+      "true",
+      "Use an empty disposable test database and explicitly opt in",
+    );
+    process.env.DATABASE_URL = databaseUrl;
+    process.env.NODE_ENV = "test";
+    const { db, pool, usersTable, emailsTable, emailAttachmentObjectsTable } =
+      await import("@workspace/db");
+    const { eq, inArray } = await import("drizzle-orm");
+    const { prisma } = await import("./lib/prisma.js");
+    const { adminUpdateUser } = await import("./modules/admin/admin.service.js");
+    const {
+      createPersistentAttachment,
+      getAttachmentStorageQuota,
+      cleanupStaleOrphanedAttachments,
+      attachmentUrl,
+    } = await import("./modules/emails/attachments.service.js");
+    const ids = [randomUUID(), randomUUID()];
+    const previousQuota = process.env.STORAGE_QUOTA_BYTES;
+    const blocker = await pool.connect();
+    try {
+      const existing = await pool.query("SELECT count(*)::int AS count FROM users");
+      assert.equal(existing.rows[0].count, 0, "Refusing to modify a database containing users");
+      await db.insert(usersTable).values(
+        ids.map((id) => ({
+          id,
+          email: `${id}@test.invalid`,
+          passwordHash: "not-a-login-hash",
+          firstName: "Test",
+          lastName: "Concurrency",
+          role: "admin" as const,
+        })),
+      );
+
+      // Wait until both independent connections really contend, not just two
+      // sequential calls wrapped in Promise.all. Release the blocker on failure.
+      async function waitForTwoWaiters(lockType: "relation" | "advisory") {
+        for (let attempt = 0; attempt < 100; attempt += 1) {
+          const result = await pool.query(
+            `SELECT count(*)::int AS count FROM pg_locks
+          WHERE NOT granted AND locktype = $1
+          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
+            [lockType],
+          );
+          if (result.rows[0].count >= 2) return;
+          await delay(50);
+        }
+        assert.fail("Two database lock waiters were not observed");
+      }
+
+      await t.test("two concurrent demotions leave one active administrator", async () => {
+        await blocker.query("BEGIN");
+        await blocker.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
+        const resultsPromise = Promise.allSettled(
+          ids.map((id) => adminUpdateUser(id, { role: "user" })),
+        );
+        try {
+          await waitForTwoWaiters("relation");
+        } finally {
+          await blocker.query("COMMIT");
+        }
+        const results = await resultsPromise;
+        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
+        const failure = results.find((r) => r.status === "rejected");
+        assert.ok(failure?.status === "rejected");
+        assert.equal(failure.reason.statusCode, 409);
+        const remaining = await pool.query(
+          "SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND is_active",
+        );
+        assert.equal(remaining.rows[0].count, 1);
+      });
+
+      for (const organizationId of ["personal", "phase4-test-organization"]) {
+        await t.test(`concurrent uploads cannot exceed ${organizationId} quota`, async () => {
+          process.env.STORAGE_QUOTA_BYTES = "10";
+          const scope = JSON.stringify(
+            organizationId === "personal"
+              ? ["attachment-quota", organizationId, ids[0]]
+              : ["attachment-quota", organizationId],
+          );
+          await blocker.query("BEGIN");
+          await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [scope]);
+          const resultsPromise = Promise.allSettled(
+            [0, 1].map((index) =>
+              createPersistentAttachment({
+                ownerUserId: organizationId === "personal" ? ids[0]! : ids[index]!,
+                organizationId,
+                filename: `file-${index}.txt`,
+                mimeType: "text/plain",
+                contents: Buffer.from("abcdef"),
+              }),
+            ),
+          );
+          try {
+            await waitForTwoWaiters("advisory");
+          } finally {
+            await blocker.query("COMMIT");
+          }
+          const results = await resultsPromise;
+          assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
+          const failure = results.find((r) => r.status === "rejected");
+          assert.ok(failure?.status === "rejected");
+          assert.equal(failure.reason.statusCode, 413);
+          assert.equal((await getAttachmentStorageQuota(ids[0]!, organizationId)).usedBytes, 6);
+        });
+      }
+
+      await t.test("referenced first page does not starve an orphan on the next page", async () => {
+        const records = Array.from({ length: 51 }, (_, index) => ({
+          id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
+          ownerUserId: ids[0]!,
+          organizationId: "personal",
+          storageKey: `phase4-cursor/${index}`,
+          filename: "cursor.txt",
+          mimeType: "text/plain",
+          size: 1,
+          checksumSha256: "0".repeat(64),
+          createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
+        }));
+        await db.insert(emailAttachmentObjectsTable).values(records);
+        await db.insert(emailsTable).values({
+          userId: ids[0]!,
+          fromEmail: "test@test.invalid",
+          attachments: records
+            .slice(0, 50)
+            .map((r) => ({
+              filename: r.filename,
+              url: attachmentUrl(r.id),
+              size: r.size,
+              mimeType: r.mimeType,
+            })),
+        });
+        await cleanupStaleOrphanedAttachments(true);
+        const survivors = await db
+          .select()
+          .from(emailAttachmentObjectsTable)
+          .where(
+            inArray(
+              emailAttachmentObjectsTable.id,
+              records.map((r) => r.id),
+            ),
+          );
+        assert.equal(survivors.length, 50);
+        assert.ok(!survivors.some((r) => r.id === records[50]!.id));
+        assert.equal(
+          (await db.select().from(emailsTable).where(eq(emailsTable.userId, ids[0]!))).length,
+          1,
+        );
+      });
+    } finally {
+      await blocker.query("ROLLBACK");
+      blocker.release();
+      await db
+        .delete(emailAttachmentObjectsTable)
+        .where(inArray(emailAttachmentObjectsTable.ownerUserId, ids));
+      await db.delete(usersTable).where(inArray(usersTable.id, ids));
+      if (previousQuota === undefined) delete process.env.STORAGE_QUOTA_BYTES;
+      else process.env.STORAGE_QUOTA_BYTES = previousQuota;
+      await prisma.$disconnect();
+      await pool.end();
+    }
+  },
+);
```
