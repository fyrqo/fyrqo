/**
 * Routes that stay JavaScript beside the Rust server (RFC 0046 §4), asked over a socket as a visitor asks them: every
 * header with its place, the exact bytes, bodies that go piece by piece both ways, and a session that both kinds of
 * routes use. The TypeScript side is the app behind its real server.
 */
import { type IncomingMessage, request } from 'node:http'
import { connect } from 'node:net'
import { serve } from '../packages/fyrqo/src/serve/index.ts'
import type { AppLike } from '../packages/fyrqo/src/serve/types.ts'
import { masked } from './parity-cookies.ts'
import { type Case, json } from './rust-parity-api.ts'
import { besideCases } from './rust-parity-beside.ts'

interface Answer {
  status: number
  /** Names and values, as they came. */
  headers: [name: string, value: string][]
  body: Buffer
}

/** Bun's server writes the type of a text its own way. */
const typed = (value: string): string => value.toLowerCase()

/** What Bun's server says of bytes without a type. The Rust server says nothing of them. */
const UNTYPED = 'application/octet-stream'

/** Headers of the server itself, and those that no two answers have the same. */
const OWN = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'x-request-id'])

function open(origin: string, c: Case): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const headers = { ...c.headers, host: 'localhost' }
    const asked = request(`${origin}${c.path}`, { method: c.method ?? 'GET', headers }, resolve)
    asked.on('error', reject)
    asked.end(c.body)
  })
}

async function ask(origin: string, c: Case): Promise<Answer> {
  const answer = await open(origin, c)
  const { rawHeaders } = answer
  const headers = rawHeaders.flatMap((name, i): [string, string][] =>
    i % 2 === 0 ? [[name.toLowerCase(), rawHeaders[i + 1] ?? '']] : [],
  )
  const pieces: Buffer[] = []
  for await (const piece of answer) pieces.push(piece)
  return { status: answer.statusCode ?? 0, headers, body: Buffer.concat(pieces) }
}

/** The headers without what differs by nature. */
const compared = (answer: Answer): string[] =>
  answer.headers
    .filter(([name, value]) => !OWN.has(name) && !(name === 'content-type' && value === UNTYPED))
    .map(([name, value]) => {
      if (name === 'set-cookie') return `${name}: ${masked(value)}`
      return `${name}: ${name === 'content-type' ? typed(value) : value}`
    })
    // Two of one name keep their order.
    .sort((a, b) => (a.split(':')[0] ?? '').localeCompare(b.split(':')[0] ?? ''))

function differences(c: Case, x: Answer, y: Answer): string[] {
  const found: string[] = []
  const [a, b] = [compared(x), compared(y)]
  if (x.status !== y.status) found.push(`status ${x.status} ≠ ${y.status}`)
  if (a.join('\n') !== b.join('\n')) {
    const only = (these: string[], those: string[]): string =>
      these.filter((line) => !those.includes(line)).join(' | ') || 'none'
    found.push(`headers\n    only ts:   ${only(a, b)}\n    only rust: ${only(b, a)}`)
  }
  if (!x.body.equals(y.body) && x.status !== 500)
    found.push(`body ${x.body.toString().slice(0, 200)} ≠ ${y.body.toString().slice(0, 200)}`)
  return found.map((what) => `${c.method ?? 'GET'} ${c.path}: ${what}`)
}

/** Sends each piece of a body only when the one before it has come back. */
async function echoed(origin: string): Promise<string> {
  const { hostname, port } = new URL(origin)
  const socket = connect(Number(port), hostname)
  socket.on('error', () => {})
  let got = ''
  socket.on('data', (bytes) => {
    got += bytes
  })
  socket.write(
    'POST /api/desk/echo HTTP/1.1\r\nhost: localhost\r\ntransfer-encoding: chunked\r\n\r\n',
  )
  try {
    for (const piece of ['first', 'second', 'third']) {
      socket.write(`${piece.length.toString(16)}\r\n${piece}\r\n`)
      if (!(await within(() => got.includes(piece)))) return `${piece} was held back: ${got}`
    }
    socket.write('0\r\n\r\n')
    return (await within(() => got.endsWith('0\r\n\r\n'))) ? 'all came at once' : `no end: ${got}`
  } finally {
    socket.destroy()
  }
}

async function within(so: () => boolean): Promise<boolean> {
  const end = performance.now() + 5000
  while (!so()) {
    if (performance.now() > end) return false
    await Bun.sleep(2)
  }
  return true
}

const SIGN_IN = {
  path: '/api/desk-notes',
  method: 'POST',
  headers: json,
  body: '{"user":"ann","items":["a"]}',
}
/** Handlers in Rust and in JavaScript, one after the other, with one visitor's cookies. */
const VISIT: Case[] = [
  SIGN_IN,
  // Compiled: it sees whom the JavaScript signed in.
  { path: '/api/session' },
  { path: '/api/session', method: 'PUT' },
  { path: '/api/desk-notes', method: 'DELETE' },
  { path: '/api/session' },
  { path: '/api/desk-notes', method: 'DELETE' },
  SIGN_IN,
  // Every session of the person that the JavaScript named as its owner.
  { path: '/api/session?user=ann', method: 'PATCH' },
  { path: '/api/session' },
  { path: '/api/desk-notes?do=later' },
]

async function visited(origin: string): Promise<string[]> {
  let cookie = ''
  const seen: string[] = []
  for (const step of VISIT) {
    const headers = { ...step.headers, ...(cookie ? { cookie } : {}) }
    const answer = await ask(origin, { ...step, headers })
    const set = answer.headers.flatMap(([name, value]) => (name === 'set-cookie' ? [value] : []))
    // One without a value is gone.
    if (set[0]) cookie = /^([^;]+=[^;]+)/.exec(set[0])?.[1] ?? ''
    // What is left of a session's life can straddle a second.
    const shapes = set.map((line) => masked(line).replace(/Max-Age=\d{2,}/, 'Max-Age=…'))
    seen.push(`${step.method ?? 'GET'} ${step.path}: ${answer.status} ${answer.body} ${shapes}`)
  }
  // What the last one deferred.
  let kept = ''
  const done = async (): Promise<boolean> => {
    kept = (await ask(origin, { path: '/api/desk-notes?do=later' })).body.toString()
    return kept === '"done"'
  }
  for (let i = 0; i < 100 && !(await done()); i++) await Bun.sleep(10)
  return [...seen, `deferred: ${kept}`]
}

/** What a request knows of its visitor, who is still there, once a hook has sent another body than its stream. */
async function dropped(origin: string): Promise<string> {
  await ask(origin, { path: '/api/desk-files?ticks&after=replace' })
  let seen = 'null'
  for (let i = 0; i < 100 && seen === 'null'; i++) {
    await Bun.sleep(10)
    seen = (await ask(origin, { path: '/api/desk-files?seen' })).body.toString()
  }
  return seen
}

/** Compares both runtimes; the number of failed checks. */
export async function compareBeside(app: AppLike, rust: string): Promise<number> {
  const server = await serve(app, { listen: ['127.0.0.1:0'], shutdown: { signals: false } })
  const ts = `http://127.0.0.1:${server.port}`
  let failed = 0
  const report = (what: string, problems: string[]): void => {
    if (problems.length) failed++
    console.log([`${problems.length ? '✗' : '✓'} ${what}`, ...problems].join('\n  '))
  }
  const { log, error } = console
  // Some fail on purpose, and signing in is told to the log.
  Object.assign(console, { log() {}, error() {} })
  const answers: string[] = []
  for (const c of besideCases) answers.push(...differences(c, await ask(ts, c), await ask(rust, c)))
  const echoes = [await echoed(ts), await echoed(rust)]
  const [a, b] = [await visited(ts), await visited(rust)]
  const drops = [await dropped(ts), await dropped(rust)]
  Object.assign(console, { log, error })
  await server.stop()
  report(`JavaScript beside the server: ${besideCases.length} answers, every header`, answers)
  report(
    'JavaScript beside the server: a body goes piece by piece, both ways',
    echoes.filter((how) => how !== 'all came at once'),
  )
  const visits = a.flatMap((step, i) => (step === b[i] ? [] : [`ts:   ${step}\n    rust: ${b[i]}`]))
  if (!a.some((step) => step.includes('"user":"ann"'))) visits.push('nobody was signed in')
  if (a.at(-1) !== 'deferred: "done"') visits.push('the deferred work was not done')
  report('JavaScript beside the server: one session, in Rust and in JavaScript', visits)
  report(
    'JavaScript beside the server: a body that a hook drops is no visitor that leaves',
    drops.filter((seen) => seen !== '{"aborted":false}'),
  )
  return failed
}
