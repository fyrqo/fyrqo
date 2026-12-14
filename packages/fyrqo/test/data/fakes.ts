/** Stand-ins for the Workers bindings the Cloudflare drivers use. */

/** An in-memory Workers KV with paged `list` (two keys a page) and recorded TTLs. */
export function fakeKv() {
  const map = new Map<string, string>()
  const ttls: Record<string, number | undefined> = {}
  return {
    ttls,
    map,
    async get(k: string) {
      return map.get(k) ?? null
    },
    async put(k: string, v: string, o?: { expirationTtl?: number }) {
      map.set(k, v)
      ttls[k] = o?.expirationTtl
    },
    async delete(k: string) {
      map.delete(k)
    },
    async list({ prefix = '', cursor }: { prefix?: string; cursor?: string }) {
      const all = [...map.keys()].filter((k) => k.startsWith(prefix)).sort()
      const from = Number(cursor ?? 0)
      const keys = all.slice(from, from + 2).map((name) => ({ name }))
      const done = from + 2 >= all.length
      return { keys, list_complete: done, ...(done ? {} : { cursor: String(from + 2) }) }
    },
  }
}

/** An in-memory R2 bucket with paged `list`. */
export function fakeR2() {
  const map = new Map<string, { data: Uint8Array<ArrayBuffer>; type?: string }>()
  return {
    map,
    async get(k: string) {
      const o = map.get(k)
      if (!o) return null
      return {
        body: new Response(o.data).body as ReadableStream<Uint8Array>,
        size: o.data.byteLength,
        httpEtag: `"${o.data.byteLength}"`,
        ...(o.type ? { httpMetadata: { contentType: o.type } } : {}),
      }
    },
    async put(
      k: string,
      v: ArrayBuffer | Uint8Array | string,
      o?: { httpMetadata?: { contentType?: string } },
    ) {
      if (v instanceof ReadableStream) throw new Error('R2 needs a known length')
      const data = typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v)
      map.set(k, {
        data,
        ...(o?.httpMetadata?.contentType ? { type: o.httpMetadata.contentType } : {}),
      })
    },
    async delete(k: string) {
      map.delete(k)
    },
    async list({ prefix = '', cursor }: { prefix?: string; cursor?: string }) {
      const all = [...map.keys()].filter((k) => k.startsWith(prefix)).sort()
      const from = Number(cursor ?? 0)
      const done = from + 2 >= all.length
      return {
        objects: all.slice(from, from + 2).map((key) => ({ key })),
        truncated: !done,
        ...(done ? {} : { cursor: String(from + 2) }),
      }
    },
  }
}
