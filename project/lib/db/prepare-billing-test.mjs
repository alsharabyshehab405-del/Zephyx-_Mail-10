import pg from 'pg';
import {readFileSync} from 'node:fs';
if (process.env.RAILWAY_ENVIRONMENT_NAME !== 'Billing-test' || !process.env.DATABASE_URL) {
  throw new Error("Only run inside Railway Billing-test with its own separate test database");
}
const db=new pg.Client({connectionString:process.env.DATABASE_URL});
await db.connect();
try {
  await db.query(readFileSync(new URL('./zephyx-organizer.sql',import.meta.url),'utf8'));
  await db.query(readFileSync(new URL('./zephyx-memory.sql',import.meta.url),'utf8'));
  console.log('Zephyx organizer tables ready');
} finally {await db.end()}
