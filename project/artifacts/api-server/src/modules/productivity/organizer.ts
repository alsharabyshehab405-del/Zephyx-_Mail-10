import type { Router, Request } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pool } from "@workspace/db";
import type { AuthenticatedRequest } from "../../middlewares/auth.js";

const contact = z.object({ name:z.string().trim().min(1).max(150), email:z.string().trim().email().max(254).toLowerCase(), phone:z.string().trim().max(40) });
const folder = z.object({ name:z.string().trim().min(1).max(100), color:z.string().regex(/^#[0-9a-f]{6}$/i), parent:z.string().max(128) });
const event = z.object({ title:z.string().trim().min(1).max(150), location:z.string().trim().max(150), startsAt:z.string().datetime(), endsAt:z.string().datetime() });
const bad = (statusCode=400) => Object.assign(new Error("Invalid organizer request"),{statusCode});

export function organizer(router:Router) {
  function action(method:"get"|"post"|"patch"|"delete", route:string, fn:(user:string, req:Request, id:string)=>Promise<unknown>) {
    router[method]("/organizer/"+route, async (req:Request,res:import("express").Response) => {
      res.set("Cache-Control","no-store");
      try {
        const user = (req as unknown as AuthenticatedRequest).user.sub;
        const result = await fn(user,req,String(req.params.id ?? ""));
        if (!result) return res.status(404).json({error:"Not found"});
        return res.json(result);
      } catch (e) {
        const err = e as {code?:string;statusCode?:number};
        const status = e instanceof z.ZodError ? 400 : err.code==="23505" ? 409 : err.statusCode ?? 500;
        return res.status(status).json({error:"Organizer operation failed"});
      }
    });
  }
  action("get","contacts",async user => (await pool.query("SELECT id,name,email,phone FROM zephyx_contacts WHERE user_id=$1 ORDER BY name,email",[user])).rows);
  action("post","contacts",async (user,req) => {
    const c=contact.parse(req.body);
    return (await pool.query("INSERT INTO zephyx_contacts(id,user_id,name,email,phone) VALUES($1,$2,$3,$4,$5) RETURNING id",[randomUUID(),user,c.name,c.email,c.phone])).rows[0];
  });
  action("patch","contacts/:id",async (user,req,id) => {
    const c=contact.parse(req.body);
    return (await pool.query("UPDATE zephyx_contacts SET name=$3,email=$4,phone=$5 WHERE id=$1 AND user_id=$2 RETURNING id",[id,user,c.name,c.email,c.phone])).rows[0];
  });
  action("delete","contacts/:id",async (user,_,id) => (await pool.query("DELETE FROM zephyx_contacts WHERE id=$1 AND user_id=$2 RETURNING id",[id,user])).rows[0]);
  action("patch","events/:id",async (user,req,id) => {
    const e=event.parse(req.body);
    if (Date.parse(e.startsAt)>=Date.parse(e.endsAt)) throw bad();
    return (await pool.query("UPDATE calendar_events SET title=$3,location=$4,starts_at=$5,ends_at=$6,updated_at=now() WHERE id=$1 AND user_id=$2 AND provider='local' RETURNING id",[id,user,e.title,e.location,e.startsAt,e.endsAt])).rows[0];
  });
  action("get","folders",async user => (await pool.query(
    "SELECT f.id,f.name,f.color,coalesce(p.id,'') AS parent FROM folders f LEFT JOIN zephyx_folder_parents r ON r.child_id=f.id LEFT JOIN folders p ON p.id=r.parent_id AND p.user_id=f.user_id WHERE f.user_id=$1 ORDER BY f.name,f.id",[user])).rows);
  async function save(user:string,req:Request,existing:string) {
    const data=folder.parse(req.body);
    const client=await pool.connect();
    const id=existing || randomUUID();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user]);
      const rows=await client.query<{id:string;parent:string|null}>("SELECT f.id,r.parent_id AS parent FROM folders f LEFT JOIN zephyx_folder_parents r ON r.child_id=f.id WHERE f.user_id=$1 FOR UPDATE OF f",[user]);
      const map=new Map(rows.rows.map(row=>[row.id,row.parent] as const));
      if (existing && !map.has(existing)) throw bad(404);
      const visited=new Set([id]);
      for(let cursor=data.parent;cursor;cursor=map.get(cursor) ?? "") {
        if (!map.has(cursor) || visited.has(cursor)) throw bad();
        visited.add(cursor);
      }
      if(existing) await client.query("UPDATE folders SET name=$3,color=$4 WHERE id=$1 AND user_id=$2",[id,user,data.name,data.color]);
      else await client.query("INSERT INTO folders(id,user_id,name,color) VALUES($1,$2,$3,$4)",[id,user,data.name,data.color]);
      await client.query("DELETE FROM zephyx_folder_parents WHERE child_id=$1",[id]);
      if(data.parent) await client.query("INSERT INTO zephyx_folder_parents VALUES($1,$2)",[id,data.parent]);
      await client.query("COMMIT");
      return {id};
    } catch(e) {await client.query("ROLLBACK"); throw e}
    finally {client.release()}
  }
  action("post","folders",(user,req)=>save(user,req,""));
  action("patch","folders/:id",save);
  action("delete","folders/:id",async (user,_,id) => (await pool.query("DELETE FROM folders WHERE id=$1 AND user_id=$2 RETURNING id",[id,user])).rows[0]);
  // Filing is local. Never archive a provider message or change its read state.
  action("patch","file/:id",async (user,req,id)=>{
    const destination=z.string().max(128).parse(req.body?.folder);
    return (await pool.query("UPDATE emails SET custom_folder_id=NULLIF($3::text,'') WHERE id=$1 AND user_id=$2 AND ($3='' OR EXISTS(SELECT 1 FROM folders WHERE id=$3 AND user_id=$2)) RETURNING id",[id,user,destination])).rows[0];
  });
}
