/** Databases of the `data` options alone, by their driver; `data-types.test.ts` writes `data.d.ts` and runs tsc here. */
import { platformContext } from 'fyrqo/cloudflare'
import type { JobContext } from 'fyrqo/jobs'
import type { AppDatabase, Database, RequestContext } from 'fyrqo/server'

export async function use(ctx: RequestContext, job: JobContext): Promise<void> {
  // SQLite: batches and transactions, with nothing to check first.
  await ctx.db.batch([{ sql: 'DELETE FROM a' }, { sql: 'DELETE FROM b WHERE id = ?', params: [1] }])
  const n = await ctx.db.transaction(async (tx) => (await tx.run('DELETE FROM t')).changes)
  n.toFixed()
  ctx.db.dialect.toUpperCase()
  await job.db.transaction(async () => {})
  await move(ctx.db)
  // Inside a transaction is the same kind of database: a function that takes `ctx.db` runs there too.
  await ctx.db.transaction(async (tx) => move(tx))
  // Queues, schedules and Durable Objects of a Worker get the stores with the same types.
  await move(platformContext({}).db)
  await platformContext({}).dbs.edge.batch([])
  // D1 has batches and no transactions.
  await ctx.dbs.edge.batch([])
  // @ts-expect-error D1 has none
  await ctx.dbs.edge.transaction(async () => {})
  // A database made in Rust: what it has is not known here.
  // @ts-expect-error it may have none
  await ctx.dbs.native.batch([])
  await old(ctx.db)
}

const move = (db: AppDatabase) => db.transaction(async (tx) => tx.query('SELECT 1'))
const old = async (db: Database) => (db.batch ? db.batch([]) : [])
