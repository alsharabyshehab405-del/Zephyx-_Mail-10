import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
const db = new PGlite();
try {
  await db.exec("CREATE TABLE users(id text PRIMARY KEY); CREATE TABLE folders(id text PRIMARY KEY); INSERT INTO users VALUES ('a'),('b'); INSERT INTO folders VALUES ('root'),('child');");
  const sql = readFileSync(new URL('./zephyx-organizer.sql', import.meta.url),'utf8');
  await db.exec(sql);
  await db.exec(sql);
  await db.exec("INSERT INTO zephyx_contacts VALUES ('1','a','Test','a@example.org',''),('2','b','Test','a@example.org',''); INSERT INTO zephyx_folder_parents VALUES ('child','root')");
  await assert.rejects(db.exec("INSERT INTO zephyx_folder_parents VALUES ('root','root')"));
  await db.exec("DELETE FROM folders WHERE id='root'; DELETE FROM users WHERE id='a'");
  for (const [table,n] of [['folders',1],['zephyx_folder_parents',0],['zephyx_contacts',1]]) assert.equal((await db.query('SELECT * FROM '+table)).rows.length,n);
  console.log('Disposable DB checks passed');
} finally {await db.close()}
