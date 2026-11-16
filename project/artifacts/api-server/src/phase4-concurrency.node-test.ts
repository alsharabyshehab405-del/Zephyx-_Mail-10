import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

test(
  "phase 4: real PostgreSQL concurrency and cursor traversal",
  {
    skip: !databaseUrl ? "TEST_DATABASE_URL is absent; live PostgreSQL tests were NOT run" : false,
    timeout: 60_000,
  },
  async (t) => {
    assert.equal(
      process.env.PHASE4_ALLOW_DB_TESTS,
      "true",
      "Use an empty disposable test database and explicitly opt in",
    );
    process.env.DATABASE_URL = databaseUrl;
    process.env.NODE_ENV = "test";
    const { db, pool, usersTable, emailsTable, emailAttachmentObjectsTable } =
      await import("@workspace/db");
    const { eq, inArray } = await import("drizzle-orm");
    const { prisma } = await import("./lib/prisma.js");
    const { adminUpdateUser } = await import("./modules/admin/admin.service.js");
    const {
      createPersistentAttachment,
      getAttachmentStorageQuota,
      cleanupStaleOrphanedAttachments,
      attachmentUrl,
    } = await import("./modules/emails/attachments.service.js");
    const ids = [randomUUID(), randomUUID()];
    const previousQuota = process.env.STORAGE_QUOTA_BYTES;
    const blocker = await pool.connect();
    try {
      const existing = await pool.query("SELECT count(*)::int AS count FROM users");
      assert.equal(existing.rows[0].count, 0, "Refusing to modify a database containing users");
      await db.insert(usersTable).values(
        ids.map((id) => ({
          id,
          email: `${id}@test.invalid`,
          passwordHash: "not-a-login-hash",
          firstName: "Test",
          lastName: "Concurrency",
          role: "admin" as const,
        })),
      );

      // Wait until both independent connections really contend, not just two
      // sequential calls wrapped in Promise.all. Release the blocker on failure.
      async function waitForTwoWaiters(lockType: "relation" | "advisory") {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const result = await pool.query(
            `SELECT count(*)::int AS count FROM pg_locks
          WHERE NOT granted AND locktype = $1
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
            [lockType],
          );
          if (result.rows[0].count >= 2) return;
          await delay(50);
        }
        assert.fail("Two database lock waiters were not observed");
      }

      await t.test("two concurrent demotions leave one active administrator", async () => {
        await blocker.query("BEGIN");
        await blocker.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
        const resultsPromise = Promise.allSettled(
          ids.map((id) => adminUpdateUser(id, { role: "user" })),
        );
        try {
          await waitForTwoWaiters("relation");
        } finally {
          await blocker.query("COMMIT");
        }
        const results = await resultsPromise;
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        const failure = results.find((r) => r.status === "rejected");
        assert.ok(failure?.status === "rejected");
        assert.equal(failure.reason.statusCode, 409);
        const remaining = await pool.query(
          "SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND is_active",
        );
        assert.equal(remaining.rows[0].count, 1);
      });

      for (const organizationId of ["personal", "phase4-test-organization"]) {
        await t.test(`concurrent uploads cannot exceed ${organizationId} quota`, async () => {
          process.env.STORAGE_QUOTA_BYTES = "10";
          const scope = JSON.stringify(
            organizationId === "personal"
              ? ["attachment-quota", organizationId, ids[0]]
              : ["attachment-quota", organizationId],
          );
          await blocker.query("BEGIN");
          await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [scope]);
          const resultsPromise = Promise.allSettled(
            [0, 1].map((index) =>
              createPersistentAttachment({
                ownerUserId: organizationId === "personal" ? ids[0]! : ids[index]!,
                organizationId,
                filename: `file-${index}.txt`,
                mimeType: "text/plain",
                contents: Buffer.from("abcdef"),
              }),
            ),
          );
          try {
            await waitForTwoWaiters("advisory");
          } finally {
            await blocker.query("COMMIT");
          }
          const results = await resultsPromise;
          assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
          const failure = results.find((r) => r.status === "rejected");
          assert.ok(failure?.status === "rejected");
          assert.equal(failure.reason.statusCode, 413);
          assert.equal((await getAttachmentStorageQuota(ids[0]!, organizationId)).usedBytes, 6);
        });
      }

      await t.test("referenced first page does not starve an orphan on the next page", async () => {
        const records = Array.from({ length: 51 }, (_, index) => ({
          id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          ownerUserId: ids[0]!,
          organizationId: "personal",
          storageKey: `phase4-cursor/${index}`,
          filename: "cursor.txt",
          mimeType: "text/plain",
          size: 1,
          checksumSha256: "0".repeat(64),
          createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        }));
        await db.insert(emailAttachmentObjectsTable).values(records);
        await db.insert(emailsTable).values({
          userId: ids[0]!,
          fromEmail: "test@test.invalid",
          attachments: records
            .slice(0, 50)
            .map((r) => ({
              filename: r.filename,
              url: attachmentUrl(r.id),
              size: r.size,
              mimeType: r.mimeType,
            })),
        });
        await cleanupStaleOrphanedAttachments(true);
        const survivors = await db
          .select()
          .from(emailAttachmentObjectsTable)
          .where(
            inArray(
              emailAttachmentObjectsTable.id,
              records.map((r) => r.id),
            ),
          );
        assert.equal(survivors.length, 50);
        assert.ok(!survivors.some((r) => r.id === records[50]!.id));
        assert.equal(
          (await db.select().from(emailsTable).where(eq(emailsTable.userId, ids[0]!))).length,
          1,
        );
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await db
        .delete(emailAttachmentObjectsTable)
        .where(inArray(emailAttachmentObjectsTable.ownerUserId, ids));
      await db.delete(usersTable).where(inArray(usersTable.id, ids));
      if (previousQuota === undefined) delete process.env.STORAGE_QUOTA_BYTES;
      else process.env.STORAGE_QUOTA_BYTES = previousQuota;
      await prisma.$disconnect();
      await pool.end();
    }
  },
);
