# Zephyx Webhook Delivery V4

V4 fixes the remaining V3 TypeScript defect and retains the scheduler isolation hardening.

- Corrected IPv6 loopback reference in `webhook-ssrf.ts`.
- Corrected the Drizzle `eq()` call for `organizationWebhooksTable.active` in `webhook-delivery.ts`.
- Webhook recovery/publishing runs independently of the email scheduler advisory lock.
- Webhook scheduler errors no longer stop email scheduling.
- Scheduler shutdown closes the webhook queue connection.
- Delivery includes an `Idempotency-Key` equal to the immutable event ID.
- Verification runs Prisma generation before typecheck, then webhook/signature tests, Prisma validation, and the scheduler integration check.
- Scheduler integration coverage verifies a webhook job is published alongside the email scheduler concurrency path.
- No database reset is performed by the verification script.
