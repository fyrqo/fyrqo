/** `wrangler types <file> -c <config>`: the `Env` of the bindings the guide uses, as Wrangler writes it. */
const [, , , out, , config] = process.argv
const c = Bun.JSONC.parse(await Bun.file(config).text())
const bindings = [
  ...(c.kv_namespaces ?? []).map((b) => `${b.binding}: KVNamespace;`),
  ...(c.d1_databases ?? []).map((b) => `${b.binding}: D1Database;`),
  ...(c.r2_buckets ?? []).map((b) => `${b.binding}: R2Bucket;`),
  ...(c.queues?.producers ?? []).map((b) => `${b.binding}: Queue;`),
  ...(c.ratelimits ?? []).map((b) => `${b.name}: RateLimit;`),
  ...Object.entries(c.vars ?? {}).map(([name, value]) => `${name}: ${JSON.stringify(value)};`),
]
await Bun.write(out, `interface Env {\n\t${bindings.join('\n\t')}\n}\n`)
