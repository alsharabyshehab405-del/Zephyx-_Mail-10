import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type Stripe from "stripe";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";

type Plan = { name:string; months:number; amount_minor:number; currency:string };
type Enrollment = { id:string; plan_id:string; state:string; session_id:string|null; stripe_customer:string|null };

function returnUrl() {
  const url = new URL(process.env.BILLING_PAGE_URL ?? "");
  if (url.protocol !== "https:") throw new Error("Invalid billing URL");
  return url.href;
}

export function registerRecurring(app: Express, client: () => Stripe, amount: (p:Plan) => number) {
  app.get("/api/payments/recurring", requireAuth, async (req,res) => {
    const user = (req as AuthenticatedRequest).user.sub;
    const [row] = await prisma.$queryRaw<{state:string; manage:boolean}[]>`
      SELECT state, stripe_customer IS NOT NULL AS manage FROM zephyx_auto_renew
      WHERE customer_id=${user} AND state NOT IN ('expired','canceled','incomplete_expired')`;
    res.json(row ?? {state:null, manage:false});
  });
  app.delete("/api/payments/recurring/pending", requireAuth, async (req,res) => {
    const user = (req as AuthenticatedRequest).user.sub;
    const closed = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${user} FOR UPDATE`;
      const [pending] = await tx.$queryRaw<Enrollment[]>`SELECT * FROM zephyx_auto_renew
        WHERE customer_id=${user} AND state='pending' FOR UPDATE`;
      if (!pending?.session_id) return false;
      const stripe = client();
      const session = await stripe.checkout.sessions.retrieve(pending.session_id);
      if (session.status === "complete") return false;
      if (session.status === "open") await stripe.checkout.sessions.expire(session.id);
      await tx.$executeRaw`UPDATE zephyx_auto_renew SET state='expired' WHERE id=${pending.id}::uuid`;
      return true;
    }, {timeout:25000});
    res.sendStatus(closed ? 204 : 409);
  });
  app.post("/api/payments/portal", requireAuth, async (req,res) => {
    const user = (req as AuthenticatedRequest).user.sub;
    const [row] = await prisma.$queryRaw<{stripe_customer:string}[]>`
      SELECT stripe_customer FROM zephyx_auto_renew WHERE customer_id=${user}
      AND stripe_customer IS NOT NULL AND state NOT IN ('expired','canceled','incomplete_expired') LIMIT 1`;
    if (!row) { res.sendStatus(404); return; }
    const session = await client().billingPortal.sessions.create({customer:row.stripe_customer, return_url:returnUrl()});
    res.json({url:session.url});
  });
  app.post("/api/payments/recurring", requireAuth, async (req,res) => {
    const user = (req as AuthenticatedRequest).user.sub;
    const planId = z.string().uuid().safeParse(req.body?.planId);
    if (!planId.success) { res.sendStatus(400); return; }
    const stripe = client();
    const url = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${user} FOR UPDATE`;
      const [plan] = await tx.$queryRaw<Plan[]>`SELECT name,months,currency,amount_minor
        FROM zephyx_plans WHERE id=${planId.data}::uuid AND available`;
      if (!plan) return null;
      const [prior] = await tx.$queryRaw<Enrollment[]>`SELECT * FROM zephyx_auto_renew
        WHERE customer_id=${user} AND state NOT IN ('expired','canceled','incomplete_expired')`;
      if (prior) {
        if (prior.state !== "pending" || !prior.session_id) return null;
        const session = await stripe.checkout.sessions.retrieve(prior.session_id);
        if (session.status === "open" && prior.plan_id === planId.data) return session.url;
        if (session.status === "complete") return null;
        if (session.status === "open") await stripe.checkout.sessions.expire(session.id);
        await tx.$executeRaw`UPDATE zephyx_auto_renew SET state='expired' WHERE id=${prior.id}::uuid`;
      }
      const [paid] = await tx.$queryRaw<{until:number|null; pending:boolean}[]>`SELECT
        extract(epoch FROM ((max(service_start + make_interval(months=>term_months)) FILTER (WHERE status='paid')) AT TIME ZONE 'UTC'))::bigint::float8 AS until,
        coalesce(bool_or(status='open'),false) AS pending FROM zephyx_invoices WHERE customer_id=${user} AND plan_id IS NOT NULL`;
      if (paid?.pending) return null;
      const id = randomUUID();
      const back = returnUrl();
      const until = paid?.until;
      // Checkout requires a trial end at least 48 hours ahead. Avoid overlapping a paid term.
      if (until && until > Date.now()/1000 && until < Date.now()/1000 + 172900) return null;
      const metadata = {zephyxEnrollment:id};
      const session = await stripe.checkout.sessions.create({
        mode:"subscription", client_reference_id:id, metadata, success_url:back, cancel_url:back,
        payment_method_types:["card"], subscription_data:{metadata,
          ...(until && until > Date.now()/1000 ? {trial_end:until} : {})},
        line_items:[{quantity:1, price_data:{currency:plan.currency.toLowerCase(),unit_amount:amount(plan),
          product_data:{name:plan.name}, recurring:{interval:plan.months===12?"year":"month"}}}]
      });
      await tx.$executeRaw`INSERT INTO zephyx_auto_renew(id,customer_id,plan_id,session_id)
        VALUES(${id}::uuid,${user},${planId.data}::uuid,${session.id})`;
      return session.url;
    }, {timeout:30000});
    if (!url) { res.sendStatus(409); return; }
    res.json({url});
  });
}

export async function handleRecurring(stripe: Stripe, event: Stripe.Event) {
  let subscriptionId: string|null = null;
  let invoice: Stripe.Invoice|undefined;
  if (event.type === "checkout.session.expired" && event.data.object.mode === "subscription") {
    await prisma.$executeRaw`UPDATE zephyx_auto_renew SET state='expired'
      WHERE session_id=${event.data.object.id} AND state='pending'`;
    return true;
  }
  if (event.type === "checkout.session.completed" && event.data.object.mode === "subscription") {
    subscriptionId = String(event.data.object.subscription);
  } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted"
      || event.type === "customer.subscription.created") {
    subscriptionId = event.data.object.id;
  } else if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    invoice = event.data.object;
    const parent = invoice.parent?.subscription_details?.subscription;
    subscriptionId = typeof parent === "string" ? parent : parent?.id ?? null;
  }
  if (!subscriptionId) return false;
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const enrollment = sub.metadata.zephyxEnrollment;
  if (!enrollment) return false;
  await prisma.$transaction(async tx => {
    const [row] = await tx.$queryRaw<(Plan & {customer_id:string;plan_id:string})[]>`SELECT
      a.customer_id,a.plan_id,p.name,p.currency,p.amount_minor,p.months FROM zephyx_auto_renew a
      JOIN zephyx_plans p ON p.id=a.plan_id WHERE a.id=${enrollment}::uuid FOR UPDATE OF a`;
    if (!row) throw new Error("Unknown enrollment");
    await tx.$executeRaw`UPDATE zephyx_auto_renew SET subscription_id=${sub.id},
      stripe_customer=${String(sub.customer)},state=${sub.cancel_at_period_end && sub.status==="active"?"ending":sub.status}
      WHERE id=${enrollment}::uuid AND state NOT IN ('expired','canceled','incomplete_expired')`;
    if (event.type !== "invoice.paid" || !invoice || invoice.amount_paid===0) return;
    const line = invoice.lines.data.find(item => item.parent?.type==="subscription_item_details");
    if (!line || invoice.currency!==row.currency.toLowerCase()) throw new Error("Unexpected subscription invoice");
    const settled = invoice.status_transitions.paid_at ?? event.created;
    await tx.$executeRaw`INSERT INTO zephyx_invoices
      (id,customer_id,issued_by,plan_id,description,currency,amount_minor,term_months,status,service_start,settled_at,recurring_invoice_id)
      VALUES(${randomUUID()}::uuid,${row.customer_id},${row.customer_id},${row.plan_id}::uuid,${row.name},
        ${row.currency},${row.amount_minor},${row.months},'paid',(to_timestamp(${line.period.start}) AT TIME ZONE 'UTC')::date,
        to_timestamp(${settled}),${invoice.id}) ON CONFLICT(recurring_invoice_id) DO NOTHING`;
  });
  return true;
}
