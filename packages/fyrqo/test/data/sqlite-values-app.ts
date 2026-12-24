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
// Each text in turn. One with several statements is refused on every way, and none of them runs.
const refused: unknown[] = []
for (const { sql, several } of vectors.texts) {
  if (!several) {
    await db.run(sql)
    continue
  }
  const ways = [
    db.run(sql),
    db.query(sql),
    db.batch?.([{ sql }]),
    db.transaction?.((tx) => tx.run(sql)),
  ]
  for (const way of await Promise.allSettled(ways))
    refused.push(way.status === 'rejected' ? String(way.reason) : `ran: ${sql}`)
}
// A file of 10 MB, say, that somebody writes as text into the statement.
const large = `INSERT INTO seen VALUES ('it''s; ${'x'.repeat(10_000_000)}', 1);\n`
const { changes } = await db.run(large)
const left = await db.query('SELECT name FROM sqlite_schema ORDER BY name')
console.log(JSON.stringify({ values, queries, beyond, refused, large: changes, left }))
