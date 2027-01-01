/**
 * Two versions of one app get the same requests, and what is not the same in their answers and in the files they send
 * to browsers is listed: the part of `scripts/compare-release.ts` that asks.
 *
 * The requests come from the app itself, so a new example needs no list here: its routes, the links and forms in its
 * pages, what its API document describes and the files its build wrote. Every address is asked for as a page, as JSON,
 * by the client router, in part, compressed, in another language and again with its `ETag`. Every route gets every
 * method. All of it is asked by a visitor who signed in and by one who did not.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { type IncomingMessage, request } from 'node:http'
import { join } from 'node:path'
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  gunzipSync,
  zstdDecompressSync,
} from 'node:zlib'
import { mediaExample, sample } from '../packages/fyrqo/src/api-docs/schema.ts'
import * as defaults from '../packages/fyrqo/src/config/all-defaults.ts'
import { record, records } from '../packages/fyrqo/src/config/guards.ts'
import type { Difference } from './release-changes.ts'
import { type Script, sameCode } from './same-code.ts'

/** One version of an app, running. */
export interface Version {
  port: number
  /** The folder of the files its build wrote for browsers. */
  files: string
  /** The app's own folder. */
  dir: string
}

export interface RunningApp {
  name: string
  /** Its routes, as `fyrqo routes` writes them: `/blog/[slug]`. */
  routes: string[]
  /** The `Cookie` header of a visitor who signed in to the old version. */
  session: string
  old: Version
  new: Version
}

interface Ask {
  name: string
  method: string
  headers?: Record<string, string>
  body?: string
}

interface Answer {
  status: number
  headers: Record<string, string>
  body: string
  /** The milliseconds from its beginning to its end. */
  lasted: number
}

/** The same thing in both versions. A built file has a hash in its name, so it can have two addresses. */
interface Place {
  shown: string
  old: string
  new: string
}

type Part = Pick<Difference, 'part' | 'old' | 'new'>
type Json = Record<string, unknown>

/** The site both versions answer for: links and forms that begin with it are its own. */
const HOST = 'app.test'
const SITE = `http://${HOST}`
const DAY = 86_400_000
/** How long an answer may take, and how long a live stream may take to send something. */
const TIMEOUT = 20_000
const FIRST_EVENT = 1_000
/** The time a server gets to notice that a visitor has left (ms): the next one is not to meet them. */
const LEAVING = 50
/** After an answer that lasted longer than this, the other reads of its address go out at once. */
const LONG = 500
/** Addresses asked for at the same time. */
const LANES = 8
/** Links are followed from the routes, and from the pages those lead to: the next page of a list, not all of them. */
const DEPTH = 2

/** Values for `[id]`: a word, a number, an escaped space, and bytes that are no text. */
const PARAMS = ['a', '1', 'a%20b', '%E0%A4%A']

/** What a visitor fills in where the app does not say what it wants. */
const USUAL: Record<string, string> = {
  name: 'Ada',
  email: 'ada@example.com',
  age: '36',
  role: 'admin',
  text: 'Hello',
  note: 'Hello',
  answer: 'Hello',
}

/** The addresses Fyrqo itself may answer at, such as `/_fyrqo/health`. */
const OWN = Object.entries(defaults).flatMap(([name, value]) =>
  name.endsWith('_PATH') && typeof value === 'string' && /^\/[^{]*$/.test(value) ? [value] : [],
)

/** Those that tell about all requests before. Asked beside others, one may or may not know of them yet. */
const COUNTING: string[] = [defaults.METRICS_PATH, defaults.PROFILE_PATH]

const HTML = { accept: 'text/html' }
const GET: Ask = { name: 'GET', method: 'GET', headers: HTML }
const READS: Ask[] = [
  GET,
  { name: 'GET with no Accept', method: 'GET' },
  { name: 'GET of JSON', method: 'GET', headers: { accept: 'application/json' } },
  {
    name: 'GET by the client router',
    method: 'GET',
    headers: { ...HTML, [defaults.NAV_HEADER]: '1' },
  },
  { name: 'GET in Spanish', method: 'GET', headers: { ...HTML, 'accept-language': 'es' } },
  { name: 'GET compressed', method: 'GET', headers: { ...HTML, 'accept-encoding': 'br, gzip' } },
  { name: 'GET of a range', method: 'GET', headers: { range: 'bytes=0-9' } },
  { name: 'HEAD', method: 'HEAD', headers: HTML },
]

/** A time, as HTTP, JSON and numbers write it. */
const TIME =
  /[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z|\b\d{13}\b|\b\d{10}\b/g

/** Zeros for the digits of a time less than a day from one of `moments`, so that its form still counts. */
function timeless(text: string, moments: number[]): string {
  const at = /^\d+$/.test(text) ? Number(text) * (text.length > 10 ? 1 : 1000) : Date.parse(text)
  return moments.some((moment) => Math.abs(at - moment) < DAY) ? text.replace(/\d/g, '0') : text
}

/**
 * What is not the same in two builds or two runs of one version, or only follows from something that is compared
 * itself. With the hashes in the names of built files and the times of the build and the request (`Built`), this is
 * all that is left out.
 */
const LEFT_OUT: { why: string; text: RegExp; by: (text: string) => string }[] = [
  {
    why: 'an id made for one request',
    text: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
    by: () => '<id>',
  },
  {
    why: 'the secret of one live connection',
    text: /\b[0-9a-f]{64}\b/g,
    by: () => '<secret>',
  },
  {
    why: 'a sealed cookie holds a random number',
    text: /\bv1\.[\w-]{40,}/g,
    by: () => 'v1.<sealed>',
  },
  {
    why: 'the id that R2 gives each upload',
    text: /"version":"[0-9a-f]{32}"/g,
    by: () => '"version":"<id>"',
  },
  { why: 'how long the server worked', text: /\bdur=[\d.]+/g, by: () => 'dur=<ms>' },
  {
    why: 'the memory the server uses now',
    text: /"(?:rss|peakRss|heapUsed|heapTotal|external)":\d+/g,
    by: (text) => text.replace(/\d+/, '<bytes>'),
  },
  {
    why: "the version of a service worker's caches: made of the names of built files, which are compared themselves",
    // The name before it has an end: without one, a text with no spaces takes time by the square of its length.
    text: /(?<=["'`][\w-]{0,64})[0-9a-z]{9,13}(?=\.(?:pages|files|personal)?["'`])/g,
    by: () => '<hash>',
  },
  {
    why: 'the hash of a script or a file, which is compared itself',
    text: /\bsha(?:256|384|512)-[\w+/-]+=*/g,
    by: (text) => `${text.slice(0, 7)}<hash>`,
  },
  {
    why: "the tag of an island's children, which are compared themselves (they name files of the build)",
    text: /\bdata-k="[\w-]+"/g,
    by: () => 'data-k="<tag>"',
  },
  {
    why: 'the cache of a PWA is named after the files of the build',
    text: /"fyrqo-[a-z0-9]{10,14}"/g,
    by: () => '"fyrqo-<hash>"',
  },
]

/** A text without what is left out. */
export const withoutLeftOut = (text: string): string =>
  LEFT_OUT.reduce((rest, { text: pattern, by }) => rest.replace(pattern, by), text)

/** Header values that follow from the body or the clock. That the header is there, and its form, still count. */
export const FOLLOWS: Record<string, (value: string, headers: Answer['headers']) => string> = {
  date: () => '<now>',
  etag: (value) => value.replace(/"[^"]*"/, '"<hash>"'),
  'content-length': () => '<length>',
  'content-range': (value) => value.replace(/\d+$/, '<length>'),
  // A file has the time of its build.
  'last-modified': () => '<then>',
  age: (value) => value.replace(/^\d+$/, '<seconds>'),
  'retry-after': (value) => value.replace(/^\d+$/, '<seconds>'),
  ratelimit: (value) => value.replace(/;t=\d+/g, ';t=<seconds>'),
  // A copy is fresh or stale by its age. A state that does not fit the age beside it stays as it is.
  [defaults.CACHE_STATE_HEADER]: (value, headers) => {
    const fresh = /\bs-maxage=(\d+)/.exec(headers['cache-control'] ?? '')?.[1]
    const states = fresh
      ? [Number(headers.age) < Number(fresh) ? 'HIT' : 'STALE']
      : ['HIT', 'STALE']
    return states.includes(value) ? 'HIT or STALE' : value
  },
}

/** The names of the headers two answers have. How a body is cut and how long it is follow from how it is compressed. */
export function headersToCompare(old: Answer['headers'], now: Answer['headers']): string[] {
  const all = [...new Set([...Object.keys(old), ...Object.keys(now)])]
  if (old['content-encoding'] === now['content-encoding']) return all
  return all.filter((name) => name !== 'content-length' && name !== 'transfer-encoding')
}

const literally = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/** Every file below a folder, as a path from it. */
const filesBelow = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) =>
        statSync(join(dir, file)).isFile(),
      )
    : []

interface BuiltFile {
  address: string
  shown: string
  data: Buffer
}

/** The files one version sends to browsers, and its texts without what is left out. */
class Built {
  readonly files: BuiltFile[]
  private readonly hashes: RegExp | undefined
  private readonly built: number

  constructor({ files, dir }: Version) {
    this.built = statSync(files).mtimeMs
    const names = filesBelow(files)
    const own = new Set(filesBelow(join(dir, 'public')))
    const hashes = names
      .filter((name) => !own.has(name))
      .flatMap((name) => name.match(/(?<=[-.])(?:[0-9a-f]{16}|[a-z0-9]{8})(?=\.)/g) ?? [])
    if (hashes.length) this.hashes = new RegExp([...new Set(hashes)].map(literally).join('|'), 'g')
    this.files = names
      .map((name) => ({ name, data: readFileSync(join(files, name)) }))
      // Shared chunks have the same name: the smallest of one version goes with the smallest of the other.
      .sort((a, b) => a.data.length - b.data.length)
      .map(({ name, data }) => ({ address: `/${name}`, shown: this.comparable(`/${name}`), data }))
  }

  comparable(text: string): string {
    const moments = [Date.now(), this.built]
    const plain = (this.hashes ? text.replace(this.hashes, '<hash>') : text).replace(TIME, (time) =>
      timeless(time, moments),
    )
    return withoutLeftOut(plain)
  }

  header(name: string, answer: Answer): string {
    const value = answer.headers[name]
    return value === undefined
      ? ''
      : this.comparable(FOLLOWS[name]?.(value, answer.headers) ?? value)
  }
}

/** How to read each encoding, also when the server is not at the end yet. */
const DECODERS: Record<string, (data: Uint8Array) => Buffer> = {
  br: (data) => brotliDecompressSync(data, { finishFlush: constants.BROTLI_OPERATION_FLUSH }),
  gzip: (data) => gunzipSync(data, { finishFlush: constants.Z_SYNC_FLUSH }),
  zstd: (data) => zstdDecompressSync(data, { finishFlush: constants.ZSTD_e_flush }),
}

/** The answer so far. A header sent more than once, as `Set-Cookie` is, keeps every value. */
function answer(res: IncomingMessage, data: Buffer, began: number): Answer {
  const headers: Record<string, string> = {}
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    const name = res.rawHeaders[i]?.toLowerCase() ?? ''
    const value = res.rawHeaders[i + 1] ?? ''
    headers[name] = name in headers ? `${headers[name]}\n${value}` : value
  }
  const decode = data.length ? DECODERS[headers['content-encoding'] ?? ''] : undefined
  const body = (decode?.(data) ?? data).toString()
  return { status: res.statusCode ?? 0, headers, body, lasted: performance.now() - began }
}

/**
 * One request over a connection of its own, from the loopback address `from`: a limit per visitor counts it for that
 * one. A live stream is read up to its first event. A server that hangs up has answered with status 0.
 */
function ask(port: number, path: string, what: Ask, from: string): Promise<Answer> {
  return new Promise((resolve) => {
    const failed = ({ message }: Error): void =>
      resolve({ status: 0, headers: {}, body: message, lasted: 0 })
    const headers = { host: HOST, ...what.headers }
    const to = { host: '127.0.0.1', port, path, method: what.method, headers, agent: false }
    const req = request({ ...to, localAddress: from }, (res) => {
      const began = performance.now()
      const parts: Buffer[] = []
      const soFar = (): Answer => answer(res, Buffer.concat(parts), began)
      const done = (): void => resolve(soFar())
      const live = res.headers['content-type']?.startsWith('text/event-stream') ?? false
      const enough = (): void => {
        const read = soFar()
        // Before the end of the request: that fails the answer, and would be taken for it.
        resolve(new Promise((later) => setTimeout(() => later(read), LEAVING)))
        req.destroy()
      }
      if (live) setTimeout(enough, FIRST_EVENT)
      res.on('data', (part: Buffer) => {
        parts.push(part)
        if (live && soFar().body.includes('\n\n')) enough()
      })
      res.on('end', done)
      res.on('error', failed)
    })
    req.setTimeout(TIMEOUT, () => req.destroy(new Error(`no answer in ${TIMEOUT / 1000} s`)))
    req.on('error', failed)
    req.end(what.body)
  })
}

/** The pieces a text is compared by: tags and what is between them, the lines of JSON written out, or lines. */
function pieces(type: string, text: string): string[] {
  if (/html|xml|svg/.test(type))
    return text.match(/<(script|style)\b[\s\S]*?<\/\1>|<[^>]*>|[^<]+/g) ?? []
  if (type.includes('json'))
    try {
      return JSON.stringify(JSON.parse(text), null, 1)
        .split('\n')
        .map((line) => line.trim())
    } catch {}
  return text.split('\n')
}

/** Above this many pairs to try, the changed middle of two texts is shown as one piece. */
const MAX_PAIRS = 4_000_000

/** Where two texts are not the same, piece by piece (their longest common sequence). */
export function changedPieces(a: string[], b: string[]): { old: string; new: string }[] {
  let from = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  let end = 0
  while (end < Math.min(a.length, b.length) - from && a.at(-1 - end) === b.at(-1 - end)) end++
  const x = a.slice(from, a.length - end)
  const y = b.slice(from, b.length - end)
  if (!x.length && !y.length) return []
  if (x.length * y.length > MAX_PAIRS) return [{ old: x.join(''), new: y.join('') }]
  const width = y.length + 1
  const common = new Uint32Array((x.length + 1) * width)
  const at = (i: number, j: number): number => common[i * width + j] ?? 0
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      common[i * width + j] =
        x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
  const out: { old: string; new: string }[] = []
  let open: { old: string; new: string } | undefined
  for (let i = 0, j = 0; i < x.length || j < y.length; ) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      open = undefined
      i++
      j++
      continue
    }
    if (!open) {
      open = { old: '', new: '' }
      out.push(open)
    }
    if (j >= y.length || (i < x.length && at(i + 1, j) >= at(i, j + 1))) open.old += x[i++]
    else open.new += y[j++]
  }
  return out
}

const part = (name: string, old: string, now: string): Part[] =>
  old === now ? [] : [{ part: name, old, new: now }]

const bodies = (type: string, old: string, now: string): Part[] =>
  old === now
    ? []
    : changedPieces(pieces(type, old), pieces(type, now)).flatMap((p) => part('body', p.old, p.new))

/** The links and forms in a page that lead back to the site. */
function leadsTo(html: string, address: string): { links: string[]; forms: Ask[] } {
  const links: string[] = []
  const forms: Ask[] = []
  const own = (to: string): string => {
    const url = URL.parse(to.replaceAll('&amp;', '&'), SITE + address)
    return url?.origin === SITE ? url.pathname + url.search : ''
  }
  for (const [, to = ''] of html.matchAll(/<(?:a|link rel="alternate")\b[^>]*\shref="([^"]*)"/g))
    links.push(own(to))
  for (const [form = '', attributes = ''] of html.matchAll(/<form\b([^>]*)>[\s\S]*?<\/form>/g)) {
    const names = [...form.matchAll(/\sname="([^"]+)"/g)].map((m) => m[1] ?? '')
    const fields = new URLSearchParams(names.map((name) => [name, USUAL[name] ?? 'Ada']))
    const to = own(/\saction="([^"]*)"/.exec(attributes)?.[1] ?? address)
    if (/\smethod="post"/i.test(attributes)) forms.push(formPost('POST of its form', `${fields}`))
    else links.push(to && `${to.split('?')[0]}?${fields}`)
  }
  return { links: links.filter(Boolean), forms }
}

const formPost = (name: string, body: string, origin = SITE): Ask => ({
  name,
  method: 'POST',
  headers: { ...HTML, origin, 'content-type': 'application/x-www-form-urlencoded' },
  body,
})

/** What the API document of an app says about its requests. Without one, everything here is the usual. */
class Described {
  constructor(private readonly doc: Json) {}

  private operation(route: string, method: string): Json {
    const path = route.replace(/\[+(?:\.\.\.)?(\w+)\]+/g, '{$1}')
    return record(record(record(this.doc.paths)?.[path])?.[method.toLowerCase()]) ?? {}
  }

  /** The addresses of a route: `PARAMS` for what is variable in it, and what the document gives as its values. */
  addresses(route: string): string[] {
    const { parameters } = this.operation(route, 'GET')
    const values = (where: string): [string, string][] =>
      records(parameters)
        .filter((p) => p.in === where)
        .map((p) => [String(p.name), String(sample(this.doc, p.schema))])
    const params = new Map(values('path'))
    const query = String(new URLSearchParams(values('query')))
    const filled = route.replace(/\[+(?:\.\.\.)?(\w+)\]+/g, (all, name) => params.get(name) ?? all)
    const plain = route.includes('[')
      ? PARAMS.map((value) => route.replace(/\[+[^\]]+\]+/g, value))
      : [route]
    if (!filled.includes('[')) plain.push(filled, ...(query ? [`${filled}?${query}`] : []))
    return [...new Set(plain)]
  }

  /** The headers of somebody with the credentials the document names. */
  credentials(): Record<string, string> {
    const schemes = record(record(this.doc.components)?.securitySchemes) ?? {}
    const headers: Record<string, string> = {}
    for (const scheme of records(Object.values(schemes)))
      if (scheme.type === 'apiKey' && scheme.in === 'header') headers[String(scheme.name)] = 'a-key'
      else if (scheme.type === 'http') headers.authorization = 'Bearer a-token'
    return headers
  }

  /** The bodies a route describes for a method, else the usual one as JSON. */
  async bodies(route: string, method: string): Promise<Ask[]> {
    const content = record(record(this.operation(route, method).requestBody)?.content) ?? {}
    const asks: Ask[] = []
    for (const [type, media] of Object.entries(content)) {
      const example = mediaExample(this.doc, record(media) ?? {})
      if (type === 'multipart/form-data') {
        const form = new FormData()
        for (const [field, value] of Object.entries(record(example) ?? {}))
          form.append(field, new Blob([String(value)], { type: 'text/plain' }), 'a.txt')
        const encoded = new Response(form)
        const headers = { origin: SITE, 'content-type': encoded.headers.get('content-type') ?? '' }
        asks.push({
          name: `${method} of a file`,
          method,
          headers,
          body: await encoded.text(),
        })
      } else if (/\bjson$/.test(type)) asks.push(json(method, example, type))
    }
    return asks.length ? asks : [json(method, USUAL)]
  }
}

const json = (method: string, body: unknown, type = 'application/json'): Ask => ({
  name: method,
  method,
  headers: { 'content-type': type },
  body: JSON.stringify(body),
})

/** The requests that may change something, for one route: every method, and the bodies it may get. */
async function writes(route: string, described: Described, forms: Ask[]): Promise<Ask[]> {
  const posts = await described.bodies(route, 'POST')
  const post = posts[0] ?? json('POST', USUAL)
  const again = { ...post, headers: { ...post.headers, 'idempotency-key': 'the-same' } }
  return [
    ...posts,
    { ...post, name: 'POST of half a body', body: post.body?.slice(0, 1) ?? '' },
    { ...post, name: 'POST of nothing', body: '' },
    { ...again, name: 'POST with an Idempotency-Key' },
    { ...again, name: 'POST with that Idempotency-Key again' },
    formPost('POST of a form', String(new URLSearchParams(USUAL))),
    formPost('POST of a form of another site', 'name=Ada', 'https://other.test'),
    ...forms,
    ...(await described.bodies(route, 'PUT')),
    ...(await described.bodies(route, 'PATCH')),
    ...(await described.bodies(route, 'DELETE')),
    { name: 'OPTIONS', method: 'OPTIONS' },
    {
      name: 'OPTIONS of another site',
      method: 'OPTIONS',
      headers: { origin: 'https://app.example.com', 'access-control-request-method': 'POST' },
    },
  ]
}

const place = (address: string): Place => ({ shown: address, old: address, new: address })

/** Both versions of an app, asked side by side. */
class Comparison {
  readonly found: Difference[] = []
  asked = 0
  private visitors = 0
  /** Who reads each address. */
  private readonly readers = new Map<string, string>()
  private readonly old: Built
  private readonly now: Built
  private credentials: Record<string, string> = {}

  constructor(private readonly app: RunningApp) {
    this.old = new Built(app.old)
    this.now = new Built(app.new)
  }

  private add(request: string, address: string, parts: Part[]): void {
    for (const p of parts) this.found.push({ app: this.app.name, request, address, ...p })
  }

  /** A visitor from an address nobody else has. Only Linux answers on all of 127.0.0.0/8. */
  private somebody(): string {
    const n = ++this.visitors
    return process.platform === 'linux' ? `127.1.${n >> 8}.${n & 255}` : '127.0.0.1'
  }

  /**
   * The one visitor who reads an address. Addresses are read side by side, and those of one folder may share a limit:
   * with one visitor for all, each server would count them in the order they happen to come.
   */
  private readerOf({ shown }: Place): string {
    const from = this.readers.get(shown) ?? this.somebody()
    this.readers.set(shown, from)
    return from
  }

  private async ask(
    at: Place,
    what: Ask,
    { from = '127.0.0.1', own = what, body = true } = {},
  ): Promise<[Answer, Answer]> {
    this.asked++
    const [old, now] = await Promise.all([
      ask(this.app.old.port, at.old, what, from),
      ask(this.app.new.port, at.new, own, from),
    ])
    const headers = headersToCompare(old.headers, now.headers)
    this.add(what.name, at.shown, [
      ...part('status', String(old.status), String(now.status)),
      ...headers.flatMap((h) => part(h, this.old.header(h, old), this.now.header(h, now))),
      ...(body
        ? bodies(
            now.headers['content-type'] ?? '',
            this.old.comparable(old.body),
            this.now.comparable(now.body),
          )
        : []),
    ])
    return [old, now]
  }

  private signedIn(what: Ask): Ask {
    const headers = { ...what.headers, ...this.credentials, cookie: this.app.session }
    return { ...what, name: `${what.name}, signed in`, headers }
  }

  /** The API document, compared like any answer. */
  async described(): Promise<Described> {
    const [{ status, body }] = await this.ask(place(defaults.OPENAPI_PATH), {
      name: 'GET',
      method: 'GET',
    })
    const doc: unknown = status === 200 ? JSON.parse(body) : undefined
    const described = new Described(record(doc) ?? {})
    this.credentials = described.credentials()
    return described
  }

  /**
   * Requests that only read, in turn, as an address may count them. Where an answer lasts long, for a late part of
   * its page, the rest go out at once.
   */
  private async reads(at: Place, asks: Ask[], of: { from?: string; body?: boolean } = {}) {
    for (const [i, what] of asks.entries()) {
      const answers = await this.ask(at, what, of)
      if (answers.every(({ lasted }) => lasted < LONG)) continue
      await Promise.all(asks.slice(i + 1).map((one) => this.ask(at, one, of)))
      return
    }
  }

  /** Everything that only reads one address. Gives back the old version's page. */
  async read(at: Place, body = true): Promise<string> {
    const from = this.readerOf(at)
    const [old, now] = await this.ask(at, GET, { from, body })
    const again = (etag = '"none"'): Ask => ({
      name: 'GET with the ETag it had',
      method: 'GET',
      headers: { ...HTML, 'if-none-match': etag },
    })
    // One that only one version sends is a difference itself, and the 304 only follows from it.
    if (old.headers.etag && now.headers.etag)
      await this.ask(at, again(old.headers.etag), { from, own: again(now.headers.etag), body })
    await this.reads(at, READS.slice(1), { from, body })
    return old.headers['content-type']?.includes('html') ? old.body : ''
  }

  async readSignedIn(at: Place): Promise<void> {
    await this.reads(
      at,
      READS.map((what) => this.signedIn(what)),
      { from: this.readerOf(at) },
    )
  }

  async write(at: Place, asks: Ask[]): Promise<void> {
    for (const what of asks) await this.ask(at, what, { from: this.somebody() })
    for (const what of asks) await this.ask(at, this.signedIn(what), { from: this.somebody() })
    // What the writes left behind.
    await this.reads(at, READS.slice(0, 3), { from: this.somebody() })
  }

  /** Whether the old version's build wrote what is at an address. */
  isFile(address: string): boolean {
    return this.old.files.some((file) => file.address === address)
  }

  /** The files for browsers: how each is sent, and what is in it. */
  async files(): Promise<void> {
    const rest = new Map<string, BuiltFile[]>()
    for (const file of this.now.files) rest.set(file.shown, [...(rest.get(file.shown) ?? []), file])
    const both: Both[] = this.old.files.map((old) => ({ old, now: rest.get(old.shown)?.shift() }))
    for (const now of [...rest.values()].flat()) both.push({ old: undefined, now })
    await inLanes(both, async ({ old, now }) => {
      if (old)
        await this.read({ shown: old.shown, old: old.address, new: (now ?? old).address }, false)
    })
    const same = this.sameScripts(both)
    const changed = both.filter(
      (pair) => !same.has(pair) && this.text(pair.old) !== this.text(pair.now),
    )
    const code = changed.filter(({ old, now }) => /\.(?:js|css)$/.test((old ?? now)?.shown ?? ''))
    // What a browser runs or draws with is told by its size: the names in it are the bundler's.
    if (code.length) this.add('file', '', [clientCode(code)])
    for (const file of changed) if (!code.includes(file)) this.inFile(file)
  }

  /** The scripts that are the same code, also when the minifier gave its variables other letters. */
  private sameScripts(both: Both[]): Set<Both> {
    const script = (file?: BuiltFile): Script | undefined =>
      file && { address: file.address, text: file.data.toString() }
    const pairs = both
      .filter(({ old, now }) => (old ?? now)?.shown.endsWith('.js'))
      .map((pair) => ({ pair, old: script(pair.old), now: script(pair.now) }))
    const same = sameCode(pairs, {
      old: (text) => this.old.comparable(text),
      now: (text) => this.now.comparable(text),
    })
    return new Set([...same].map(({ pair }) => pair))
  }

  private text(file: BuiltFile | undefined): string {
    const side = file && this.old.files.includes(file) ? this.old : this.now
    return file ? side.comparable(file.data.toString('latin1')) : ''
  }

  private inFile({ old, now }: Both): void {
    const address = (old ?? now)?.shown ?? ''
    const size = (file?: BuiltFile): string => (file ? `${file.data.length} bytes` : '')
    const text = old && now && !old.data.includes(0)
    const parts = text
      ? bodies(address, this.old.comparable(`${old.data}`), this.now.comparable(`${now.data}`))
      : part('file', size(old), size(now))
    this.add('file', address, parts)
  }
}

/** A built file in both versions, or only in one. */
interface Both {
  old: BuiltFile | undefined
  now: BuiltFile | undefined
}

/** An app's changed code as one difference: its files, and how much more there is to load. */
function clientCode(files: Both[]): Part {
  const loaded = (file?: BuiltFile): number =>
    file ? brotliCompressSync(file.data).length / 1024 : 0
  const more = files.reduce((sum, { old, now }) => sum + loaded(now) - loaded(old), 0)
  const most = Math.max(0, Math.ceil(more * 10) / 10)
  const lines = (side: 'old' | 'now'): string =>
    files.map((f) => `${(f.old ?? f.now)?.shown}: ${f[side]?.data.length ?? 'no'} bytes`).join('\n')
  return {
    part: 'client code',
    old: lines('old'),
    new: `at most ${most} KB more with Brotli\n${lines('now')}`,
  }
}

/** Calls `visit` for each item, `LANES` at a time. */
async function inLanes<T>(items: T[], visit: (item: T) => Promise<void>): Promise<void> {
  const rest = items.values()
  const lane = async (): Promise<void> => {
    for (const item of rest) await visit(item)
  }
  await Promise.all(Array.from({ length: LANES }, lane))
}

/** Asks both versions of an app and lists what is not the same. */
export async function compareAnswers(
  app: RunningApp,
): Promise<{ found: Difference[]; asked: number }> {
  const comparison = new Comparison(app)
  const described = await comparison.described()
  const missing = { route: '', address: '/no/such/page' }
  const routes = [
    ...app.routes.flatMap((route) =>
      described.addresses(route).map((address) => ({ route, address })),
    ),
    missing,
  ]
  const channels = filesBelow(join(app.old.dir, 'src', 'channels')).map(
    (file) => defaults.CHANNEL_PREFIX + file.replace(/\.tsx?$/, ''),
  )
  const known = new Set([...routes.map((r) => r.address), ...OWN, ...channels])
  const forms = new Map<string, Ask[]>()
  let pages = [...known].filter(
    (address) => !comparison.isFile(address) && !COUNTING.includes(address),
  )
  for (let depth = 0; depth <= DEPTH && pages.length; depth++) {
    const next = new Set<string>()
    await inLanes(pages, async (address) => {
      const leads = leadsTo(await comparison.read(place(address)), address)
      forms.set(address, leads.forms)
      for (const link of leads.links) if (!known.has(link)) next.add(link)
    })
    pages = [...next]
    for (const address of pages) known.add(address)
  }
  await comparison.files()
  await inLanes([...forms.keys()], (address) => comparison.readSignedIn(place(address)))
  for (const address of COUNTING) {
    await comparison.read(place(address))
    await comparison.readSignedIn(place(address))
  }
  for (const { route, address } of routes)
    await comparison.write(place(address), await writes(route, described, forms.get(address) ?? []))
  return { found: comparison.found, asked: comparison.asked }
}
