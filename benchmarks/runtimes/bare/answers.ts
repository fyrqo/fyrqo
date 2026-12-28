/**
 * What the bare servers in JavaScript answer, without a framework: Bun, Node and Deno share it, and each adds only
 * its own way to listen, to read a file and to run on several processors.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

interface Order {
  customer: string
  lines: { sku: string; count: number; price: number }[]
}

export const JSON_TYPE = 'application/json; charset=utf-8'
export const HTML_TYPE = 'text/html; charset=utf-8'
export const TEXT_TYPE = 'text/plain; charset=utf-8'

/** The start of the page, the same for every bare server: `bare/rows-head.txt`. */
const HEAD = readFileSync(join(import.meta.dirname, 'rows-head.txt'), 'utf8')

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

const isLine = (v: unknown): boolean =>
  isObject(v) &&
  typeof v.sku === 'string' &&
  Number.isInteger(v.count) &&
  Number(v.count) >= 1 &&
  typeof v.price === 'number'

const isOrder = (v: unknown): v is Order =>
  isObject(v) &&
  typeof v.customer === 'string' &&
  v.customer !== '' &&
  Array.isArray(v.lines) &&
  v.lines.every(isLine)

/** `/orders`: the answer to a body, or nothing when it is no order. */
export function order(body: unknown): string | undefined {
  if (!isOrder(body)) return undefined
  let total = 0
  for (const line of body.lines) total += line.count * line.price
  return JSON.stringify({ customer: body.customer, total })
}

const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const escaped = (text: string): string =>
  /[&<>"]/.test(text) ? text.replace(/[&<>"]/g, (c) => escapes[c] ?? c) : text

/** `/rows`: the page with 50 rows, whose texts are escaped as a page has to. */
export function rows(): string {
  let html = `${HEAD}<main><h1>Rows</h1><ul>`
  for (let i = 0; i < 50; i++)
    html += `<li id="${escaped(`r${i}`)}"><b>${escaped(`row ${i}`)}</b> <span>${i * 0.5}</span></li>`
  return `${html}</ul></main></body></html>`
}

/** `/notes.txt`, from the disk each time. For a small file that is quicker than to wait for it beside other requests. */
export const notes = (): Buffer<ArrayBuffer> => readFileSync(process.env.NOTES ?? '')

/** `/hello` and `/script`. */
export const hello = (name: string): string => JSON.stringify({ hello: name })
