// Disposable PostgreSQL only. Does not open the configured database.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const sql=readFileSync(new URL('./zephyx-memory.sql',import.meta.url),'utf8');
try{
  await db.exec(`CREATE TABLE users(id text primary key);
    CREATE TABLE emails(id text primary key,user_id text,account_id text,subject text,folder text,status text default 'sent',
    is_draft boolean default false,sent_at timestamptz,created_at timestamptz default now(),from_email text,
    to_addresses jsonb default '[]',cc_addresses jsonb,thread_id text,gmail_thread_id text,reply_to_id text,
    message_id text,in_reply_to text,"references" jsonb default '[]');
    INSERT INTO users VALUES ('a'),('b');`);
  await db.exec(sql);
  await db.exec(sql);
  const late=async()=> (await db.query('SELECT id FROM zephyx_memory_late')).rows.map(r=>r.id);
  await db.exec(`INSERT INTO emails(id,user_id,folder,sent_at,to_addresses,thread_id) VALUES
    ('s','a','sent',now()-interval '49 hours','[{"email":"A@Example.org"}]','t');
    INSERT INTO zephyx_memory_settings(user_id,locale,utc_offset,revision,hours,reminders_from)
    VALUES ('a','ar',180,'r',72,now()-interval '55 hours')`);
  assert.deepEqual(await late(),[]);
  await db.exec("UPDATE zephyx_memory_settings SET hours=48");
  assert.deepEqual(await late(),['s']);
  await db.exec(`INSERT INTO emails(id,user_id,folder,from_email,thread_id) VALUES
    ('other','b','inbox','a@example.org','t'),('wrong','a','inbox','x@example.org','t'),
    ('draft','a','drafts','a@example.org','t'),('unrelated','a','inbox','a@example.org','another')`);
  assert.deepEqual(await late(),['s']);
  await db.exec("UPDATE emails SET reply_to_id='s' WHERE id='unrelated'");
  assert.deepEqual(await late(),[]);
  await db.exec("DELETE FROM emails WHERE id='unrelated'; INSERT INTO zephyx_memory_dismissed VALUES('a','s')");
  assert.deepEqual(await late(),[]);
  await db.exec(`INSERT INTO zephyx_memory_scan(user_id,email_id) VALUES('a','s');
    INSERT INTO zephyx_memory_items(id,user_id,email_id,kind,title,quote) VALUES('1','a','s','mine','title','proof');
    DELETE FROM zephyx_memory_settings WHERE user_id='a'`);
  for(const t of ['items','scan','dismissed'])assert.equal((await db.query('SELECT * FROM zephyx_memory_'+t)).rows.length,0);
  assert.equal((await db.query('SELECT * FROM emails')).rows.length,4);
  console.log('MEMORY TEMP DB OK');
}finally{await db.close();}
