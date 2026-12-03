import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAdmin, requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";
import { units } from "./currency-units.js";

const plan = z.object({
  id:z.string().uuid(), name:z.string().trim().min(1).max(120),
  currency:z.string().regex(/^[A-Z]{3}$/).refine(c=>Object.prototype.hasOwnProperty.call(units,c)),
  amountMinor:z.number().int().positive().max(2147483647), months:z.union([z.literal(1),z.literal(12)])
}).strict();

export function planRouter() {
  const router=Router();
  router.get("/",requireAuth,async (_req,res)=>{
    res.json(await prisma.$queryRaw`SELECT id,name,currency,amount_minor AS "amountMinor",months
      FROM zephyx_plans WHERE available ORDER BY name,months,id`);
  });
  router.post("/",requireAdmin,async (req,res)=>{
    const input=plan.safeParse(req.body);
    if(!input.success){res.status(400).json({error:"INVALID_PLAN"});return;}
    const {id,name,currency,amountMinor,months}=input.data;
    const actor=(req as AuthenticatedRequest).user.sub;
    const rows=await prisma.$executeRaw`INSERT INTO zephyx_plans(id,name,currency,amount_minor,months,created_by)
      VALUES(${id}::uuid,${name},${currency},${amountMinor},${months},${actor}) ON CONFLICT DO NOTHING`;
    res.status(rows?201:409).json({id});
  });
  router.patch("/:id/archive",requireAdmin,async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success){res.sendStatus(400);return;}
    const count=await prisma.$executeRaw`UPDATE zephyx_plans SET available=false WHERE id=${id.data}::uuid`;
    res.status(count?200:404).json({archived:!!count});
  });
  router.post("/:id/order",requireAuth,async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const order=z.string().uuid().safeParse(req.body?.id);
    if(!id.success||!order.success){res.sendStatus(400);return;}
    const actor=(req as AuthenticatedRequest).user.sub;
    const rows=await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${actor} FOR UPDATE`;
      const current=await tx.$queryRaw<{id:string}[]>`SELECT id FROM zephyx_auto_renew
        WHERE customer_id=${actor} AND state NOT IN ('expired','canceled','incomplete_expired')`;
      if(current.length) return [];
      return tx.$queryRaw<{id:string}[]>`INSERT INTO zephyx_invoices
      (id,plan_id,customer_id,issued_by,description,currency,amount_minor,term_months)
      SELECT ${order.data}::uuid,id,${actor},${actor},name,currency,amount_minor,months
      FROM zephyx_plans WHERE id=${id.data}::uuid AND available
      ON CONFLICT DO NOTHING RETURNING id`;
    });
    if(rows.length){res.status(201).json(rows[0]);return;}
    const existing=await prisma.$queryRaw<{id:string}[]>`SELECT id FROM zephyx_invoices WHERE
       customer_id=${actor} AND plan_id=${id.data}::uuid AND (id=${order.data}::uuid OR status='open') LIMIT 1`;
    if(existing.length){res.json(existing[0]);return;}
    res.status(409).json({error:"PLAN_ORDER_UNAVAILABLE"});
  });
  router.get("/mine",requireAuth,async(req,res)=>{
    const actor=(req as AuthenticatedRequest).user.sub;
    res.json(await prisma.$queryRaw`SELECT id,description,status,service_start::text AS start,
      (service_start + make_interval(months=>term_months))::date::text AS finish,
      CASE WHEN status='open' THEN 'pending' WHEN service_start>CURRENT_DATE THEN 'scheduled'
       WHEN service_start + make_interval(months=>term_months)>CURRENT_DATE THEN 'active' ELSE 'expired' END AS phase
      FROM zephyx_invoices WHERE customer_id=${actor} AND plan_id IS NOT NULL AND status<>'void' ORDER BY created_at DESC`);
  });
  router.get("/report",requireAdmin,async(_req,res)=>{
    res.json(await prisma.$queryRaw`SELECT currency,status,count(*)::text AS count,sum(amount_minor)::text AS total
      FROM zephyx_invoices GROUP BY currency,status ORDER BY currency,status`);
  });
  return router;
}
