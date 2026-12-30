/**
 * End-to-end: what JavaScript has from the web platform, in a server in Duoryn: addresses and their queries, headers, bytes,
 * hashes and keys, tables of groups, functions that fill a list around them. Each answer is that of the app on Bun
 * alone. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** What the program does itself. */
const WORKS: Readonly<Record<string, string>> = {
  qa1: "const p = new URLSearchParams(ctx.url.searchParams); p.append('a b', 'ä&=+%~*'); return json([p.toString(), p.size, [...p.keys()], [...p.values()]])",
  qa2: "const p = new URLSearchParams(ctx.url.search); p.delete('q', 'zz'); p.set('new', `${rows.length}`); return json([...p.entries()])",
  qa3: 'const { page, ...rest } = Object.fromEntries(ctx.url.searchParams); return json([page ?? null, rest])',
  qa4: 'const p = new URLSearchParams(rows.map((r) => [r.kind, String(r.n)])); return json(p.toString())',
  qa5: "const m: Record<string, string> = { a: '1', ü: q }; const p = new URLSearchParams(m); return json(`?${p}`)",
  qa6: 'const p = new URLSearchParams(); for (const r of rows) p.append(r.kind, `${r.n}`); return json(p.toString())',
  qa8: "const p = new URLSearchParams({ q, n: `${rows.length}` }); return json({ next: '/x?' + p, has: p.has('q') })",
  qa9: "const at = new URL(ctx.request.url); const q2 = at.searchParams.get('q')?.trim() ?? ''; const all = at.searchParams.getAll('q').map((x) => x.length); return json([q2, all])",
  qa10: "const p = new URLSearchParams('?a=%zz&b=%C3%A4&c=%ff&d&=e&f=1=2&+=+'); return json([...p])",
  qa12: 'const p = new URLSearchParams(ctx.url.searchParams); let n = 0; for (const [k, v] of p) if (k && v) n++; return json([n, Array.from(p).length, Array.from(p.keys())])',
  qa13: 'const p = new URLSearchParams(ctx.url.searchParams); p.forEach((v, k) => { void v; void k }); return json(1)',
  qa14: "const next = new URLSearchParams(ctx.url.searchParams); next.set('page', String(Number(next.get('page') ?? '1') + 1)); return json({ next: `${ctx.url.pathname}?${next}` })",
  cp1: 'const seen = new Set<string>(); const out: string[] = []; const add = (r: { kind: string }) => { if (seen.has(r.kind)) return; seen.add(r.kind); out.push(r.kind) }; for (const r of rows) add(r); return json([out, seen.size])',
  cp2: "const stats = { n: 0, words: [] as string[] }; function note(w: string) { stats.n += 1; stats.words.push(w) } note(q); if (q) note('b'); return json(stats)",
  cp3: "const out: string[] = []; const say = (t: string) => { out.push(t); return out.length }; const n = say('a'); say(q); return json([out, n])",
  cp6: "const by: Record<string, number> = {}; const count = (k: string) => { by[k] = (by[k] ?? 0) + 1 }; for (const r of rows) { count(r.kind); if (r.n > 1) count('big') } return json(by)",
  cp7: "const out: string[] = []; const say = (t: string) => { out.push(t) }; for (const x of [...out, 'a', 'b']) say(x); say(String(out.length)); return json(out)",
  cp8: "const p = new URLSearchParams(); const put = (k: string, v: string | null) => { if (v) p.set(k, v) }; put('q', q); put('z', null); put('n', '1'); return json(p.toString())",
  ea1: "return json([encodeURI(q + \"/ä?x=1&y=[a]#;,'()*!~_-.@:$+% \"), decodeURI('/a%20b%2Fc%C3%A4%23%3f%25')])",
  ea2: 'return json([String.fromCharCode(97, 228, 8364), String.fromCharCode(...[104, 105]), String.fromCharCode(65 + rows.length)])',
  ea3: "const by: Record<string, number> = {}; for (const r of rows) by[r.kind] = r.n; delete by['b']; delete by[q]; return json(by)",
  ea4: 'const o: { a: number; secret?: string; l: { x?: number } } = { a: 1, secret: q, l: { x: 1 } }; delete o.secret; delete o.l.x; return json(o)',
  ea5: 'const m = new Map(rows.map((r) => [r.kind, r.n])); const out: string[] = []; m.forEach((n, k) => { if (n > 1) return; out.push(`${k}:${n}`) }); let t = 0; m.forEach((n) => { t += n }); return json([out, t])',
  ea6: 'const s = new Set(rows.map((r) => r.kind)); const out: string[] = []; s.forEach((k) => { out.push(k) }); return json(out)',
  ea7: 'const out: string[] = []; ctx.url.searchParams.forEach((v, k) => { out.push(`${k}=${v}`) }); return json(out)',
  ea9: 'const g = Map.groupBy(rows, (r) => r.n > 1); return json([g.get(true)?.length ?? 0, [...g.keys()], g.size])',
  ea10: "const pick = (a: string, ...more: string[]) => [a, ...more].join('-'); return json([pick(q), pick('a', q), pick('a', ...rows.map((r) => r.kind), 'z')])",
  ea11: "const g = Object.groupBy(rows, (r) => (r.kind === 'a' ? 'first' : 'rest')); return json({ first: g.first?.map((r) => r.n) ?? [], rest: (g.rest ?? []).length })",
  ea12: 'const g = Object.groupBy(rows, (r) => r.kind); return json(Object.entries(g).map(([k, l]) => ({ k, n: l?.length ?? 0 })))',
  ba1: 'const enc = new TextEncoder(); const dec = new TextDecoder(); const b = enc.encode(q); return json([b.length, dec.decode(b), [...b], b.byteLength])',
  ba2: "const d = await crypto.subtle.digest({ name: 'SHA-1' }, coder.encode(q)); return json([d.byteLength, new Uint8Array(d).toHex(), new Uint8Array(d).toBase64()])",
  ba3: "const d = new Uint8Array(await crypto.subtle.digest('SHA-512', coder.encode(q))); let s = ''; for (const b of d) s += b.toString(16).padStart(2, '0'); return json(s)",
  ba4: "const key = await crypto.subtle.importKey('raw', coder.encode('secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); const sig = await crypto.subtle.sign('HMAC', key, coder.encode(q)); const ok = await crypto.subtle.verify('HMAC', key, sig, coder.encode(q)); return json([ok, new Uint8Array(sig).toHex(), await crypto.subtle.verify('HMAC', key, sig, coder.encode('other'))])",
  ba5: "return json([createHash('sha256').update(q).digest('hex'), createHash('sha1').update(q).update('x').digest('base64'), createHmac('sha256', 'k').update(q).digest('base64url')])",
  ba14: "const h = createHash('sha256'); h.update(q); return json(h.digest('hex'))",
  ba15: "let part = q; let key = 'k'; const h = createHmac('sha256', key).update(part); part += '!'; key = 'x'; h.update(part, 'utf8').update('z'); const n = part.length; part = ''; return json({ n, sum: h.update(q + n).digest('base64url') })",
  ba16: "const a = createHash('sha1'); const b = node.createHash('sha512'); a.update(q); b.update(coder.encode(q)); a.update('2'); const x = a.digest('hex'); return json([x, b.update(x).digest('base64')])",
  ba17: "const h = createHash('sha256'); h.update(q); if (q === '') return json('none'); return json(rows.map((r) => r.name).concat(h.digest('hex')))",
  ba18: "const h = createHash('sha256'); h.update(q); const sum = h.digest('hex'); if (rows.length > 9) return json(new Intl.NumberFormat('en').format(q.length)); return json(sum)",
  ba6: "return json([randomBytes(16).toString('hex').length, node.randomUUID().length, node.createHash('sha512').update(q).digest('hex')])",
  ba7: "const a = createHmac('sha256', 'k').update(q).digest(); const b = createHmac('sha256', 'k').update('x').digest(); return json(timingSafeEqual(a, b))",
  ba8: 'return json([Array.from(new Uint8Array([1, 256, -1, 2.7])), new Uint8Array(3).length, Array.from(coder.encode(q), (b) => b % 2)])',
  ba9: "const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); const etag = `\"${hex(new Uint8Array(await crypto.subtle.digest('SHA-256', coder.encode(JSON.stringify(rows))))).slice(0, 16)}\"`; return json(etag)",
  ba10: "return json(new Uint8Array(await crypto.subtle.digest('SHA-256', coder.encode(q))).reduce((s, b) => s + b.toString(16).padStart(2, '0'), ''))",
  ba13: "const sign = (t: string): string => createHmac('sha256', 'key').update(t).digest('hex'); const given = ctx.request.headers.get('x-signature') ?? ''; const want = sign(q); const ok = given.length === want.length && timingSafeEqual(coder.encode(given), coder.encode(want)); return json({ ok, want })",
  bb1: "return json([Buffer.from(q).toString('base64'), Buffer.from(q, 'utf8').toString('hex'), Buffer.from('aGk=', 'base64').toString(), Buffer.from('aGk', 'base64').toString('utf8')])",
  bb2: "const [user = '', pass = ''] = Buffer.from((ctx.request.headers.get('authorization') ?? 'Basic YTpi').slice(6), 'base64').toString().split(':'); return json({ user, pass })",
  bb3: "const b = Buffer.from('a b?_-+/==', 'base64'); return json(b.length)",
  bc2: 'const b = coder.encode(q); return json([b[0] ?? null, b.at(-1) ?? null])',
  bc7: "const b = coder.encode(q); return json(b ? 'yes' : 'no')",
  bc12: 'const h = { a: coder.encode(q) }; const c = structuredClone(h); return json([c.a.length, [...c.a]])',
  bc14: "const d = await crypto.subtle.digest('SHA-256', coder.encode(q)); return json(Buffer.from(d).toString('hex'))",
  bc15: "const b = coder.encode(q); return json([b.includes(97), b.indexOf(97), b.join('-')])",
  bc16: 'return json([new TextDecoder().decode(new Uint8Array([239, 187, 191, 104, 105])), new TextDecoder().decode(new Uint8Array([255, 65]))])',
  bc18: "return json([Buffer.from([1, 2, 300]).toString('hex'), Buffer.from('€').length])",
  bc19: 'const all = new Uint8Array([5, 1, 3]); const s = [...all].sort((x, y) => x - y); return json([s, Array.from(all)])',
  bc20: 'return json([new Uint8Array(2.5 as number).length])',
  hh1: "const h = new Headers({ 'X-One': ' a ', 'x-two': q || 'none' }); h.append('x-one', 'b'); h.set('x-three', '3'); h.delete('x-two'); return json([h.get('X-ONE'), h.has('x-two'), h.get('zz'), [...h], [...h.keys()]], { headers: h })",
  hh2: "const h = new Headers([['b', '1'], ['a', q]]); if (q) h.set('x-q', q); return new Response('x', { status: 201, headers: h })",
  hh3: "const h = new Headers(); h.set('content-type', 'text/csv; charset=utf-8'); return new Response(`a,${q}`, { headers: h })",
  hh4: "const h = new Headers(); h.set('content-type', q ? 'text/html' : 'text/plain'); return new Response('<b>x</b>', { headers: h })",
  hh6: 'const h = new Headers(); let n = 0; for (const [k, v] of h) n += k.length + v.length; h.forEach((v, k) => { n += v.length + k.length }); return json(n)',
  hh8: "const make = (s: number): Headers => { const h = new Headers({ vary: 'accept' }); h.set('cache-control', `max-age=${s}`); return h }; return json(1, { headers: make(5) })",
  hh9: "const h = new Headers(); try { h.set(q, 'x') } catch { return json('bad') } return json([...h])",
  hh10: "const a = new Headers({ a: '1' }); const b = new Headers(a); b.set('a', '2'); return json([a.get('a'), b.get('a')])",
  hh11: "const m: Record<string, string> = { 'x-a': '1', 'x-b': q }; return json(1, { headers: new Headers(m) })",
  hh12: "return json(1, { headers: new Headers({ etag: '\"abc\"', 'x-ü': 'a' }) })",
  hh13: "const h = new Headers(); h.set('x-l', 'ä'); return json(1, { headers: h })",
  hh15: "ctx.setHeader('x-a', 'ctx'); const h = new Headers({ 'x-a': 'own' }); return json(1, { headers: h })",
  hh16: "const h: Record<string, string> = { 'x-a': '1' }; if (q) h['x-q'] = '2'; return json(1, { headers: h })",
  hh17: "const base = { 'x-a': '1' }; return json(1, { headers: { ...base, 'x-b': '2' } })",
  rg1: "const m = q.match(/^(?<y>\\d+)-(?<m>\\d+)$/); if (!m) return json('none'); return json({ y: m.groups!.y, n: Number(m.groups?.m), all: m[0] })",
  rg2: "const m = WHEN.exec(q); const { y, m: mo = 'x' } = m?.groups ?? {}; return json([y ?? null, mo])",
  rg3: "const out: string[] = []; for (const m of q.matchAll(/(?<l>[a-z])(?<d>\\d)?/g)) out.push(`${m.groups!.l}${m.groups?.d ?? '-'}`); return json(out)",
  rg4: "return json([...q.matchAll(/(?<l>[a-z])/g)].map((m) => m.groups?.l ?? ''))",
  rg5: 'const m = WHEN.exec(q); if (m?.groups) { const { y, m: mo } = m.groups; return json([y, mo]) } return json(0)',
  rg6: "const m = /(?<a>x)|(?<b>y)/.exec(q); const f = (m: { groups: { a: string } }) => m.groups.a; return json([m?.groups?.a ?? null, m?.groups?.b ?? null, f({ groups: { a: 'z' } })])",
  rg7: 'const m = WHEN.exec(q); return json(m?.groups ? { ...m.groups } : null)',
  rg8: "const m = WHEN.exec(q); if (!m?.groups) return json('no', { status: 400 }); return json([m.groups.y, m.groups.m, typeof m.groups.y])",
  rg10: "const y = WHEN.exec(q)?.groups?.y; return json(y ?? 'none')",
  requrl2:
    "const { searchParams, pathname } = new URL(ctx.request.url); return json([pathname, searchParams.get('q'), searchParams.has('x')])",
  ctxurl:
    "const { searchParams } = ctx.url; return json([searchParams.get('q'), searchParams.getAll('q'), searchParams.has('q')])",
  params:
    "const p = ctx.url.searchParams; const page = Number(p.get('page') ?? '1'); return json(page)",
  entries: 'return json(Object.fromEntries(ctx.url.searchParams))',
  entries2:
    "const out: string[] = []; for (const [k, v] of ctx.url.searchParams) out.push(k + '=' + v); return json(out)",
  spstr: 'return json(ctx.url.searchParams.toString())',
  spsize: 'return json(ctx.url.searchParams.size)',
  usp: "const p = new URLSearchParams({ a: q, b: '1' }); return json(p.toString())",
  usp2: "const p = new URLSearchParams(); p.set('a', q); p.append('b', '2'); p.append('b', 'x y'); return json(`/x?${p}`)",
  usp3: "const p = new URLSearchParams(ctx.url.search); p.set('page', '2'); p.delete('q'); return json(p.toString())",
  usp4: "const p = new URLSearchParams([['a', q], ['b', 'ä&=']]); return json(p.toString())",
  usp5: "const p = new URLSearchParams('a=1&b=%20x&b=2'); return json([p.get('a'), p.getAll('b'), p.has('z'), p.get('z')])",
  headersnew:
    "const h = new Headers(); h.set('x-a', 'b'); h.append('x-b', q || 'none'); return new Response('ok', { headers: h })",
  headersnew2:
    "const headers = new Headers({ 'content-type': 'text/plain', 'x-a': 'b' }); return new Response(q, { headers })",
  reqheaders:
    "return json([ctx.request.headers.get('accept'), ctx.request.headers.has('x-none'), ctx.request.method])",
  groupby: 'return json(Object.groupBy(rows, (r) => r.kind))',
  groupby2:
    "const g = Object.groupBy(rows, ({ n }) => (n > 1 ? 'big' : 'small')); return json([g.big?.length ?? 0, g.small?.length ?? 0])",
  mapgroupby:
    'const g = Map.groupBy(rows, (r) => r.kind); return json([...g].map(([k, l]) => ({ k, n: l.length })))',
  sha: "const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(q)); return json(Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join(''))",
  sha2: "const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(q)); return json([...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''))",
  shahex:
    "const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(q)); return json(new Uint8Array(d).toHex())",
  sha64:
    "const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(q)); return json(btoa(String.fromCharCode(...new Uint8Array(d))))",
  uuid: 'return json(crypto.randomUUID().length)',
  randbytes: 'const b = crypto.getRandomValues(new Uint8Array(8)); return json(b.length)',
  bytelen: 'return json(new TextEncoder().encode(q).length)',
  encdec: 'return json(new TextDecoder().decode(new TextEncoder().encode(q)))',
  rest: 'const sum = (...ns: number[]) => ns.reduce((a, b) => a + b, 0); return json(sum(1, 2, 3))',
  restfn: "return json(all(q, 'x', 'y'))",
  spreadcall: 'return json(Math.max(...rows.map((r) => r.n)))',
  strfrom: 'return json(String.fromCharCode(97, 98))',
  encuri: "return json([encodeURI('/a b?x=ä'), decodeURI('/a%20b')])",
  instdate:
    "const d = new Date(q); return json(Number.isNaN(d.getTime()) ? 'bad' : d.toISOString())",
  union:
    "type A = { is: 'a'; n: number } | { is: 'b'; t: string }; const x: A = q ? { is: 'a', n: 1 } : { is: 'b', t: 'z' }; return json(x.is === 'a' ? x.n : x.t)",
  del: 'const o: Record<string, number> = { a: 1, b: 2 }; delete o.a; return json(o)',
  mapforeach:
    "const m = new Map([['a', 1], ['b', 2]]); let s = ''; m.forEach((v, k) => { s += k + v }); return json(s)",
  inlookup:
    "const L: Record<string, string> = { a: 'x' }; if (q in L) return json(L[q]!); return json('none')",
  closurepush:
    "const errors: string[] = []; const need = (v: string, name: string) => { if (!v) errors.push(name) }; need(q, 'q'); need('', 'z'); return json(errors)",
  intl: "return json(new Intl.NumberFormat('en-US').format(12345.678))",
  tolocale:
    "return json([(12345.678).toLocaleString('en-US'), new Date(0).toLocaleDateString('en-US', { timeZone: 'UTC' })])",
  tryjson:
    'let v: { a: number } | null = null; try { v = JSON.parse(q) as { a: number } } catch { v = null } return json(v)',
  errmsg:
    "try { throw new Error('no ' + q) } catch (e) { return json(e instanceof Error ? e.message : 'x') }",
  nullbody: 'return new Response(null, { status: 204 })',
  text: "return new Response(`a,b\\n1,${q}`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename=\"a.csv\"' } })",
  regexgroups: "const m = /^(?<y>\\d+)-(?<m>\\d+)$/.exec(q); return json(m?.groups?.y ?? 'none')",
  matchall: 'return json([...q.matchAll(/\\w/g)].map((m) => m[0]))',
  replfn: 'return json(q.replace(/[a-z]/g, (c) => c.toUpperCase()))',
  slug: "return json(q.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))",
  clamp: 'const n = Math.min(Math.max(Number(q) || 1, 1), 100); return json(n)',
  chunk:
    'const out: number[][] = []; const l = [1, 2, 3, 4, 5]; for (let i = 0; i < l.length; i += 2) out.push(l.slice(i, i + 2)); return json(out)',
  uniq: 'return json([...new Set(rows.map((r) => r.kind))])',
  sumby:
    'return json(rows.reduce((a, r) => ({ ...a, [r.kind]: (a[r.kind] ?? 0) + r.n }), {} as Record<string, number>))',
}

/** Addresses. The program reads them itself, and leaves the odd ones to the JavaScript. */
const ADDRESSES: Readonly<Record<string, string>> = {
  qa7: 'const u = new URL(ctx.request.url); return json([u.search, u.pathname, u.hash, u.href.endsWith(u.search)])',
  ua1: "const out: string[] = []; for (const t of ['https://example.com:8080/a/b?x=1#h','HTTP://Example.COM:80','http://a.b/../c/./d/%2E%2e/e?q=ä b#ü x','https://1.2.3.4/x','https://a.com/ x \"<>`{}|~!$','  https://a.com/?  ','https://a.com/#','mailto:a@b.c','nothing','https://user:pw@a.com/','https://a.com:99999/','https://ä.de/','https://1.2.3/x','http:/a','https://a.com:0443/x?a=\\'1\\'&b=\"','https://a.com.:443/']) { try { const u = new URL(t); out.push([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href].join('|')) } catch { out.push('none') } } return json(out)",
  ub0: "const u = new URL('https://example.com:8080/a/b?x=1#h'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub1: "const u = new URL('HTTP://Example.COM:80'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub2: "const u = new URL('http://a.b/../c/./d/%2E%2e/e?q=ä b#ü x'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub3: "const u = new URL('https://1.2.3.4/x'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub4: "const u = new URL('https://a.com/ x \"<>`{}|~!$'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub5: "const u = new URL('  https://a.com/?  '); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub6: "const u = new URL('https://a.com/#'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub7: "const u = new URL('mailto:a@b.c'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub8: "const u = new URL('nothing'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub9: "const u = new URL('https://user:pw@a.com/'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub10: "const u = new URL('https://a.com:99999/'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub11: "const u = new URL('https://ä.de/'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub12: "const u = new URL('https://1.2.3/x'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub13: "const u = new URL('http:/a'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub14: "const u = new URL('https://a.com:0443/x?a=\\'1\\'&b=\"'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  ub15: "const u = new URL('https://a.com.:443/'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  uc0: "const u = new URL('/a/b?x=1#h', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc1: "const u = new URL('c', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc2: "const u = new URL('../c/', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc3: "const u = new URL('./', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc4: "const u = new URL('..', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc5: "const u = new URL('?z=1', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc6: "const u = new URL('#top', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc7: "const u = new URL('', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc8: "const u = new URL('//other.org/x', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc9: "const u = new URL('a:b', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc10: "const u = new URL('/a b/ä', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc11: "const u = new URL('.', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc12: "const u = new URL('x/../../../y', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  uc13: "const u = new URL('\\\\\\\\a', 'https://a.com/p/q/r?s=1#t'); return json(u.href)",
  ud1: "const next = new URL(ctx.request.url); next.searchParams.set('page', '2'); next.searchParams.delete('q'); next.hash = 'end'; next.pathname = '/other page'; return json([next.pathname + next.search, next.hash, next.searchParams.get('page')])",
  ud2: "const to = new URL('/login', ctx.url); to.searchParams.set('next', ctx.url.pathname + ctx.url.search); return redirect(to.pathname + to.search, 303)",
  ud3: "const u = new URL(ctx.url); u.search = ''; const bare = `${u}`.length > 10; u.search = 'a=b c'; u.searchParams.append('d', 'ü'); return json([bare, u.search, u.toString().endsWith(u.search), JSON.stringify(u).endsWith('\"')])",
  ud4: "const show = (u: URL): string => u.pathname + u.search; return json([show(ctx.url), show(new URL('/z?y', ctx.url))])",
  ud5: "return json([URL.canParse('https://a.com/x'), URL.canParse('/x', ctx.url)])",
  ud7: "const u = new URL('/feed.xml', ctx.url.origin); return json(u.pathname)",
  requrl: "const u = new URL(ctx.request.url); return json(u.searchParams.get('q'))",
  nexturl:
    "const next = new URL(ctx.url); next.searchParams.set('page', '2'); return json(next.href)",
  urlrel: "const u = new URL('/a/b?x=1#h', ctx.url); return json([u.pathname, u.search, u.hash])",
  urlparse:
    "const u = new URL('https://example.com:8080/a/b?x=1#h'); return json([u.host, u.hostname, u.port, u.protocol, u.origin, u.pathname, u.search, u.hash, u.href])",
  canparse: 'return json(URL.canParse(q))',
}

/** What has no form in Duoryn, or a list that two names have. */
const STAYS: Readonly<Record<string, string>> = {
  qa11: "const keep = new URLSearchParams(ctx.url.searchParams); const other = keep; keep.set('z', '1'); return json([other.toString(), keep.toString()])",
  cp4: "const out: string[] = []; const say = (t: string) => { out.push(t) }; const before = out; say('a'); return json([before, out])",
  cp5: 'const out: string[] = []; const say = (t: string) => { out.push(t) }; rows.forEach((r) => { say(r.kind) }); rows.map((r) => r.kind).forEach(say); return json(out)',
  cp9: "const out: string[] = []; const say = (t: string) => { out.push(t) }; say('a'); const kept = { out }; say('b'); return json(kept)",
  ea8: 'const g = Object.groupBy(rows, (r) => r.n); return json([g, Object.keys(g)])',
  ud6: "const u = new URL('https://a.com/x'); const same = u; u.pathname = '/y'; return json([same.pathname, u.pathname])",
  ba11: "return json(createHash('md5').update(q).digest('hex'))",
  ba12: "const h = createHash('sha256'); for (const { kind } of rows) h.update(kind); return json(h.digest('hex'))",
  ba19: "const h = createHash('sha256').update('a'); const other = h; h.update(q); return json(other.digest('hex'))",
  bc1: 'return json(coder.encode(q))',
  bc3: 'const b = new Uint8Array(3); b[0] = 7; b[1] = 300; return json([...b])',
  bc4: "const b = coder.encode('abc'); return json(`${b}|${String(b)}`)",
  bc5: 'const b = coder.encode(q); const c = b.slice(0, 2); return json([[...c], [...b.subarray(1)]])',
  bc6: "const a = new Uint8Array(4); a.set(coder.encode('ab'), 1); return json([...a])",
  bc8: 'const b = coder.encode(q); const c = b; return json([b === c, b.length === c.length])',
  bc9: "return json({ d: createHash('sha256').update(q).digest() })",
  bc10: "return json([Buffer.from(q) + '', Buffer.from(q).toString().length])",
  bc11: 'const b = coder.encode(q); let n = 0; for (const [i, x] of b.entries()) n += i * x; return json(n)',
  bc13: 'return new Response(coder.encode(q))',
  bc17: "const b = coder.encode('b'); const a = coder.encode('a'); return json([a < b, [b, a].length])",
  hh5: "const h = new Headers(); h.append('set-cookie', 'a=1'); h.append('set-cookie', 'b=2'); return new Response('x', { headers: h })",
  hh7: "const cache = (h: Headers, s: number) => { h.set('cache-control', `max-age=${s}`) }; const h = new Headers(); cache(h, 60); return json(1, { headers: h })",
  hh14: "return Response.json([1], { headers: new Headers({ a: 'b' }) })",
  rg9: 'const m = q.match(WHEN)?.groups; return json(m?.y ?? null)',
  isarray:
    "const v: string | string[] = q ? [q] : 'one'; return json(Array.isArray(v) ? v.length : v)",
  unknownbody:
    "const v: unknown = JSON.parse('{\"a\":1}'); return json(typeof v === 'object' && v !== null && 'a' in v)",
  hasown:
    "const L: Record<string, string> = { a: 'x' }; return json(Object.hasOwn(L, q) ? L[q] : 'none')",
  collator: 'return json(rows.map((r) => r.name).sort((a, b) => a.localeCompare(b)))',
  classy:
    'class P { constructor(readonly n: number) {} twice() { return this.n * 2 } } return json(new P(4).twice())',
  gen: 'function* g() { yield 1; yield 2 } return json([...g()])',
  timeout: 'const t = AbortSignal.timeout(1000); return json(t.aborted)',
  sleep: 'await new Promise((r) => setTimeout(r, 1)); return json(1)',
}

const ALL = { ...WORKS, ...ADDRESSES, ...STAYS }

const code = (body: string): string => `import type { EndpointHandler } from 'fyrqo/router'
import { json, redirect } from 'fyrqo/server'
import node, { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
const coder = new TextEncoder()
const WHEN = /^(?<y>\\d+)-(?<m>\\d+)$/
interface Row { name: string; kind: string; n: number }
function all(first: string, ...more: string[]) { return [first, more.join('+')].join() }
export const GET: EndpointHandler = async (ctx) => {
  ${/\burl\b/.test(body) ? 'const { url } = ctx' : ''}
  ${/\bq\b/.test(body) ? "const q = ctx.url.searchParams.get('q') ?? ''" : ''}
  ${/\brows\b/.test(body) ? "const rows: Row[] = [{ name: 'one', kind: 'a', n: 1 }, { name: 'two', kind: 'b', n: 2 }, { name: 'six', kind: 'a', n: 6 }]" : ''}
  ${body}
}
`

const ASKED = ['', 'a', '12-34', 'Hello Wörld!', 'two']

/** Texts that are addresses, nearly, or not at all. */
const WRITTEN = [
  'https://Example.com:443/a/../b/./c?x=1&x=2#part',
  'http://a.example:80',
  '//b.example/x',
  '/a%20b/ä?q=ü',
  'http://[::1]:8080/',
  'http://user:pass@a.example/',
  'http://a.example:99999/',
  'javascript:alert(1)',
  'mailto:a@b.example',
  'http://exa mple.com',
  'https://münchen.example/',
  ' https://a.example/\n',
  '?only=query',
  '\\\\a\\b',
]

describe.skipIf(!hasDuoryn)('the web platform in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both

  beforeAll(async () => {
    const files = Object.entries(ALL).map(([name, body]) => [
      `src/routes/${name}/+server.ts`,
      code(body),
    ])
    app = bothServers('duoryn-web', Object.fromEntries(files))
    both = await app.serve('web', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program does all but what has no form', () => {
    const stays = [
      ...both.log.split('Duoryn answers these too')[0]!.matchAll(/^ {2}\/(\S+): line/gm),
    ]
    expect(stays.map(([, name]) => name).sort()).toEqual(Object.keys(STAYS).sort())
  })

  const same = (name: string, asked: readonly string[]): void =>
    test(name, async () => {
      for (const q of asked) {
        const path = `/${name}${q && `?q=${encodeURIComponent(q)}`}`
        expect(await got(both.duo, path), path).toEqual(await got(both.alone, path))
      }
    })
  for (const name of Object.keys({ ...WORKS, ...STAYS })) same(name, ASKED)
  for (const name of Object.keys(ADDRESSES)) same(name, [...ASKED, ...WRITTEN])
})
