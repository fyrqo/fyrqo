/** Type assertions over the generated `data.d.ts`; `data-types.test.ts` runs tsc on this app. */
import type { RequestContext } from 'fyrqo'
import type { Database, FileStore, KvStore } from 'fyrqo/server'
import type { JobContext } from 'fyrqo/jobs'
import type { Pg, Redis } from './hooks.ts'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T
type Ctx = RequestContext

export type Checks = [
  // `drivers.db` is a function: ctx.db is what it returns, its own methods included.
  Expect<Equal<Ctx['db'], Pg>>,
  // No `drivers.kv` or `drivers.files`: the built-in ones.
  Expect<Equal<Ctx['kv'], KvStore>>,
  Expect<Equal<Ctx['files'], FileStore>>,
  // Named stores: `drivers.kvs.cache` by its type, `data.kvs.sessions` and `data.dbs.analytics` as built-in.
  Expect<Equal<Ctx['kvs']['cache'], Redis>>,
  Expect<Equal<Ctx['kvs']['sessions'], KvStore>>,
  Expect<Equal<Ctx['dbs']['analytics'], Database>>,
  // Jobs get the same stores.
  Expect<Equal<JobContext['db'], Pg>>,
  Expect<Equal<JobContext['kvs']['cache'], Redis>>,
]

export async function use(ctx: RequestContext): Promise<void> {
  await ctx.db.listen('orders')
  await ctx.kvs.cache.ping()
  await ctx.dbs.analytics.query('SELECT 1')
  // @ts-expect-error: no store of that name
  await ctx.dbs.nope.query('SELECT 1')
  if (ctx.db.transaction) await ctx.db.transaction(async (tx) => tx.run('DELETE FROM t'))
}
