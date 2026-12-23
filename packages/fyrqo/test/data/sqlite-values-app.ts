/** What `sqlite-values.test.ts` runs on each runtime: prints every row of the vectors as this runtime has it. */
import vectors from '../../spec/fixtures/sqlite.json'
import { sqlite } from '../../src/data/index.ts'

const db = sqlite(':memory:')
await db.run('CREATE TABLE seen (written TEXT, kept)')
const values: unknown[] = []
for (const { value } of vectors.values) {
  await db.run('DELETE FROM seen')
  await db.run('INSERT INTO seen VALUES (?, ?)', [value, value])
  values.push(...(await db.query('SELECT written, typeof(kept) AS type, kept FROM seen')))
}
const queries: unknown[] = []
for (const { sql, params } of vectors.queries) queries.push(await db.query(sql, params))
// The first whole number that SQLite has no room for: no runtime may keep another one in its place.
const beyond = await db
  .query('SELECT ? AS n', [2n ** 63n])
  .catch((e: unknown) => (e instanceof Error ? e.message : e))
console.log(JSON.stringify({ values, queries, beyond }))
