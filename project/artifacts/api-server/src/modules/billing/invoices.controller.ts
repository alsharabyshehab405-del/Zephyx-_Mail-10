import { expireForManualSettlement } from "./payments.js";
import { units } from "./currency-units.js";
import { planRouter } from "./plans.js";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAdmin, requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const day = new Date(value + "T00:00:00Z");
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value && value >= "0001-01-01";
});
const invoice = z.object({
  id: z.string().uuid(), email: z.string().trim().email().max(255),
  termMonths: z.union([z.literal(0), z.literal(1), z.literal(12)]).default(0),
  start: calendarDate.nullable().default(null),
  due: calendarDate.nullable().default(null),
  description: z.string().trim().min(1).max(300),
  currency: z.string().regex(/^[A-Z]{3}$/).refine(code => Object.prototype.hasOwnProperty.call(units, code)), amountMinor: z.number().int().min(1).max(2147483647),
}).strict().refine(data => Boolean(data.termMonths) === Boolean(data.start));

export function invoiceRouter() {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control","no-store"); next(); });
  router.use("/plans",planRouter());
  router.get("/", requireAuth, async (req, res) => {
    const { sub } = (req as AuthenticatedRequest).user;
    res.json(await prisma.$queryRaw`SELECT id, description, currency, amount_minor AS "amountMinor", status,
      term_months AS "termMonths", due_date::text AS due, service_start::text AS start, settled_at AS "settledAt", (service_start + make_interval(months => term_months))::date::text AS "endExclusive", created_at AS "createdAt" FROM zephyx_invoices WHERE customer_id = ${sub} ORDER BY created_at DESC, id`);
  });
  router.get("/admin", requireAdmin, async (_req, res) => {
    res.json(await prisma.$queryRaw`SELECT i.id, u.email, description, currency, amount_minor AS "amountMinor",
      status, i.term_months AS "termMonths", i.due_date::text AS due, i.service_start::text AS start, i.settled_at AS "settledAt", (i.service_start + make_interval(months => i.term_months))::date::text AS "endExclusive", i.created_at AS "createdAt" FROM zephyx_invoices i JOIN users u ON u.id=i.customer_id ORDER BY i.created_at DESC,i.id`);
  });
  router.post("/admin", requireAdmin, async (req, res) => {
    const parsed = invoice.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({error:"INVALID_INVOICE"}); return; }
    const {id,email,description,currency,amountMinor,termMonths,start,due} = parsed.data;
    const {sub} = (req as AuthenticatedRequest).user;
    const customer = await prisma.user.findUnique({where:{email:email.toLowerCase()},select:{id:true}});
    if (!customer) { res.status(404).json({error:"CUSTOMER_NOT_FOUND"}); return; }
    const inserted = await prisma.$executeRaw`INSERT INTO zephyx_invoices
      (id,customer_id,issued_by,description,currency,amount_minor,term_months,service_start,due_date)
      VALUES (${id}::uuid,${customer.id},${sub},${description},${currency},${amountMinor},${termMonths}::integer,${start}::date,${due}::date)
      ON CONFLICT (id) DO NOTHING`;
    if (!inserted) {
      const existing = await prisma.$queryRaw<{id:string}[]>`SELECT id FROM zephyx_invoices WHERE id=${id}::uuid AND
        customer_id=${customer.id} AND issued_by=${sub} AND description=${description} AND currency=${currency} AND amount_minor=${amountMinor}
        AND term_months=${termMonths}::integer AND service_start IS NOT DISTINCT FROM ${start}::date AND due_date IS NOT DISTINCT FROM ${due}::date`;
      if (!existing.length) { res.status(409).json({error:"INVOICE_CONFLICT"}); return; }
    }
    res.status(inserted ? 201 : 200).json({id});
  });
  router.patch("/admin/:id", requireAdmin, async (req, res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    const update=z.object({status:z.enum(["paid","void"])}).strict().safeParse(req.body);
    if (!id.success || !update.success) {res.status(400).json({error:"INVALID_INVOICE"});return;}
    const {sub}=(req as AuthenticatedRequest).user;
    const count=await prisma.$transaction(async tx => {
      const [open] = await tx.$queryRaw<{stripe_session:string|null}[]>`SELECT stripe_session
        FROM zephyx_invoices WHERE id=${id.data}::uuid AND status='open' FOR UPDATE`;
      if (!open) return 0;
      if (open.stripe_session && !await expireForManualSettlement(open.stripe_session)) return 0;
      return tx.$executeRaw`UPDATE zephyx_invoices AS target SET service_start=CASE WHEN target.plan_id IS NOT NULL AND ${update.data.status}='paid' THEN
      GREATEST(CURRENT_DATE, (SELECT max((prior.service_start+make_interval(months=>prior.term_months))::date)
      FROM zephyx_invoices prior WHERE prior.customer_id=target.customer_id AND prior.plan_id IS NOT NULL AND prior.status='paid'))
      ELSE target.service_start END, status=${update.data.status},settled_at=now(),settled_by=${sub}
      WHERE id=${id.data}::uuid AND status='open'`;
    }, {timeout:25000});
    if (!count) {res.status(409).json({error:"INVOICE_ALREADY_CLOSED"});return;}
    res.json({id:id.data,status:update.data.status});
  });
  return router;
}
