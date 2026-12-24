import { logger } from "../../lib/logger.js";
import express, { type Express } from "express";
import { registerRecurring, handleRecurring } from "./recurring.js";
import Stripe from "stripe";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";
import { units } from "./currency-units.js";

function client() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Missing Stripe key");
  return new Stripe(key, { timeout: 6000, maxNetworkRetries: 0 });
}

type Invoice = { id: string; description: string; currency: string; amount_minor: number;
  status: string; stripe_session: string | null; customer_id: string };

const zero = new Set("BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF".split(" "));
function stripeAmount(row: Pick<Invoice,"currency"|"amount_minor">) {
  const c = row.currency;
  const digits = zero.has(c) ? 0 : ["BHD","JOD","KWD","OMR","TND"].includes(c) ? 3 : 2;
  const scale = units[c];
  const amount = row.amount_minor * 10 ** digits / 10 ** scale;
  if (!Number.isSafeInteger(amount) || amount <= 0 ||
      (digits === 3 && amount % 10 !== 0) ||
      (["ISK","UGX"].includes(c) && amount % 100 !== 0)) {
    throw new Error("Unsupported amount precision");
  }
  return amount;
}

export async function expireForManualSettlement(sessionId: string) {
  const stripe = client();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.status === "expired") return true;
  if (session.status !== "open") return false;
  return (await stripe.checkout.sessions.expire(sessionId)).status === "expired";
}

export function registerCheckout(app: Express) {
  registerRecurring(app, client, stripeAmount);
  app.post("/api/payments/checkout", requireAuth, async (req, res) => {
    const parsed = z.string().uuid().safeParse(req.body?.invoiceId);
    if (!parsed.success) { res.sendStatus(400); return; }
    const user = (req as AuthenticatedRequest).user.sub;
    try {
      const url = await prisma.$transaction(async tx => {
        const [row] = await tx.$queryRaw<Invoice[]>`
          SELECT id,description,currency,amount_minor,status,stripe_session,customer_id
          FROM zephyx_invoices WHERE id=${parsed.data}::uuid AND customer_id=${user} FOR UPDATE`;
        if (!row) return null;
        if (row.status !== "open") return "";
        const stripe = client();
        if (row.stripe_session) {
          const old = await stripe.checkout.sessions.retrieve(row.stripe_session);
          if (old.status === "open" && old.url) return old.url;
          if (old.status !== "expired") return "";
        }
        const back = new URL(process.env.BILLING_PAGE_URL || "");
        if (back.protocol !== "https:") throw new Error("Expected HTTPS billing URL");
        const session = await stripe.checkout.sessions.create({
          mode: "payment", payment_method_types: ["card"],
          client_reference_id: row.id, metadata: { zephyxInvoice: row.id },
          success_url: back.href, cancel_url: back.href,
          line_items: [{ quantity: 1, price_data: { currency: row.currency.toLowerCase(),
            unit_amount: stripeAmount(row), product_data: { name: row.description } } }],
        }, { idempotencyKey: "zephyx:" + row.id + ":" + (row.stripe_session || "first") });
        if (!session.url) throw new Error("Missing Checkout URL");
        await tx.$executeRaw`UPDATE zephyx_invoices SET stripe_session=${session.id} WHERE id=${row.id}::uuid`;
        return session.url;
      }, { timeout: 25000 });
      if (!url) { res.sendStatus(url === null ? 404 : 409); return; }
      res.set("Cache-Control","no-store").json({url});
    } catch (error) {
      logger.error(`Stripe Checkout failed: ${error instanceof Error ? error.name : "error"}`);
      res.status(502).json({error:"CHECKOUT_UNAVAILABLE"});
    }
  });
}

export function registerStripeWebhook(app: Express) {
  app.post("/api/webhooks/stripe", express.raw({type:"application/json"}), async (req,res) => {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret || !process.env.STRIPE_SECRET_KEY) { res.sendStatus(503); return; }
    let event: Stripe.Event;
    try {
      event = client().webhooks.constructEvent(req.body, req.get("stripe-signature") || "", secret);
    } catch { res.sendStatus(400); return; }
    try {
      if (await handleRecurring(client(), event)) { res.sendStatus(200); return; }
    } catch { logger.error(`Stripe recurring settlement failed: ${event.id}`); res.sendStatus(500); return; }
    if (event.type !== "checkout.session.completed") { res.sendStatus(200); return; }
    const session = event.data.object;
    const id = session.metadata?.zephyxInvoice;
    if (!id || session.payment_status !== "paid" || session.mode !== "payment") {
      res.sendStatus(200); return;
    }
    try {
      await prisma.$transaction(async tx => {
        const first = await tx.$executeRaw`INSERT INTO zephyx_stripe_events(event_id)
          VALUES (${event.id}) ON CONFLICT DO NOTHING`;
        if (!first) return;
        const [row] = await tx.$queryRaw<Invoice[]>`SELECT id,description,currency,amount_minor,status,
          stripe_session,customer_id FROM zephyx_invoices WHERE id=${id}::uuid FOR UPDATE`;
        if (!row || row.stripe_session !== session.id || session.client_reference_id !== id ||
            session.amount_total !== stripeAmount(row) || session.currency !== row.currency.toLowerCase()) {
          throw new Error("Payment mismatch");
        }
        if (row.status === "paid") return;
        if (row.status !== "open") throw new Error("Invoice closed");
        await tx.$executeRaw`UPDATE zephyx_invoices AS target SET status='paid',settled_at=now(),
          service_start=CASE WHEN target.plan_id IS NULL THEN target.service_start ELSE
            GREATEST(CURRENT_DATE,(SELECT max((p.service_start+make_interval(months=>p.term_months))::date)
              FROM zephyx_invoices p WHERE p.customer_id=target.customer_id AND p.plan_id IS NOT NULL
              AND p.status='paid')) END WHERE target.id=${id}::uuid`;
      });
      res.sendStatus(200);
    } catch (error) {
      logger.error(`Stripe settlement failed: ${event.id} (${error instanceof Error ? error.name : "error"})`);
      res.sendStatus(500);
    }
  });
}
