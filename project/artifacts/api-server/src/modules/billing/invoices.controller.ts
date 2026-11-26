import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAdmin, requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";

const invoice = z.object({
  id: z.string().uuid(), email: z.string().trim().email().max(255),
  description: z.string().trim().min(1).max(300),
  currency: z.enum(["USD","SAR","YER"]), amountMinor: z.number().int().min(1).max(2147483647),
}).strict();

export function invoiceRouter() {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control","no-store"); next(); });
  router.get("/", requireAuth, async (req, res) => {
    const { sub } = (req as AuthenticatedRequest).user;
    res.json(await prisma.$queryRaw`SELECT id, description, currency, amount_minor AS "amountMinor", status,
      created_at AS "createdAt" FROM zephyx_invoices WHERE customer_id = ${sub} ORDER BY created_at DESC, id`);
  });
  router.get("/admin", requireAdmin, async (_req, res) => {
    res.json(await prisma.$queryRaw`SELECT i.id, u.email, description, currency, amount_minor AS "amountMinor",
      status, i.created_at AS "createdAt" FROM zephyx_invoices i JOIN users u ON u.id=i.customer_id ORDER BY i.created_at DESC,i.id`);
  });
  router.post("/admin", requireAdmin, async (req, res) => {
    const parsed = invoice.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({error:"INVALID_INVOICE"}); return; }
    const {id,email,description,currency,amountMinor} = parsed.data;
    const {sub} = (req as AuthenticatedRequest).user;
    const customer = await prisma.user.findUnique({where:{email:email.toLowerCase()},select:{id:true}});
    if (!customer) { res.status(404).json({error:"CUSTOMER_NOT_FOUND"}); return; }
    const inserted = await prisma.$executeRaw`INSERT INTO zephyx_invoices
      (id,customer_id,issued_by,description,currency,amount_minor)
      VALUES (${id}::uuid,${customer.id},${sub},${description},${currency},${amountMinor})
      ON CONFLICT (id) DO NOTHING`;
    if (!inserted) {
      const existing = await prisma.$queryRaw<{id:string}[]>`SELECT id FROM zephyx_invoices WHERE id=${id}::uuid AND
        customer_id=${customer.id} AND issued_by=${sub} AND description=${description} AND currency=${currency} AND amount_minor=${amountMinor}`;
      if (!existing.length) { res.status(409).json({error:"INVOICE_CONFLICT"}); return; }
    }
    res.status(inserted ? 201 : 200).json({id});
  });
  router.patch("/admin/:id", requireAdmin, async (req, res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    const update=z.object({status:z.enum(["paid","void"])}).strict().safeParse(req.body);
    if (!id.success || !update.success) {res.status(400).json({error:"INVALID_INVOICE"});return;}
    const {sub}=(req as AuthenticatedRequest).user;
    const count=await prisma.$executeRaw`UPDATE zephyx_invoices SET status=${update.data.status},settled_at=now(),settled_by=${sub}
      WHERE id=${id.data}::uuid AND status='open'`;
    if (!count) {res.status(409).json({error:"INVOICE_ALREADY_CLOSED"});return;}
    res.json({id:id.data,status:update.data.status});
  });
  return router;
}
