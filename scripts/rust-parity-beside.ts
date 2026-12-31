/**
 * The cases of `scripts/rust-parity.ts` for whole routes that stay JavaScript beside the Rust server (RFC 0046 §4), in
 * examples/rust-app: a service that is given the request, handlers with their context, and a page's loader and action.
 */
import { type Case, json } from './rust-parity-api.ts'

const html = { accept: 'text/html' }
const form = {
  ...html,
  origin: 'http://localhost',
  'content-type': 'application/x-www-form-urlencoded',
}
const MULTIPART = [
  'name="note"\r\n\r\nGrüße',
  'name="file"; filename="a b.txt"\r\nContent-Type: text/plain\r\n\r\nline\r\nline',
  'name="empty"; filename="none.bin"\r\nContent-Type: application/octet-stream\r\n\r\n',
]
  .map((part) => `--b\r\nContent-Disposition: form-data; ${part}\r\n`)
  .concat('--b--\r\n')
  .join('')

export const besideCases: Case[] = [
  // The request as the handler sees it: its address, its method, its headers.
  { path: '/api/desk/asked?tag=a%20b&tag=%C3%BC', status: 200, headers: { 'x-one': '1' } },
  { path: '/api/desk/asked?', status: 200, headers: { 'accept-language': 'de, en;q=0.5' } },
  ...['text', 'bytes', 'own', 'none', 'empty', 'large', 'cookies', 'stream', 'unknown'].flatMap(
    (path): Case[] => [
      { path: `/api/desk/${path}` },
      { path: `/api/desk/${path}`, method: 'HEAD' },
    ],
  ),
  // A file's length goes with its body, and not with another one that a hook sends.
  ...['?', '?after=header', '?after=replace'].flatMap((search): Case[] => [
    { path: `/api/desk-files${search}`, status: 200 },
    { path: `/api/desk-files${search}`, status: 200, method: 'HEAD' },
  ]),
  // A copy is kept of a text alone: other bytes come as they are, each time.
  ...['text', 'text', 'bytes', 'bytes'].map(
    (kind): Case => ({ path: `/api/desk-kept?kind=${kind}`, status: 200 }),
  ),
  { path: '/api/desk/text', method: 'OPTIONS' },
  { path: '/api/desk/text', status: 405, method: 'DELETE' },
  { path: '/api/desk/text', status: 201, method: 'POST', body: 'Grüße, ünï' },
  { path: '/api/desk/text', status: 201, method: 'POST', body: '' },
  { path: '/api/desk/json', method: 'POST', headers: json, body: '{"a":[1,null,"ü"]}' },
  { path: '/api/desk/json', status: 400, method: 'POST', headers: json, body: '{"a":' },
  {
    path: '/api/desk/form',
    status: 200,
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=b' },
    body: MULTIPART,
  },
  { path: '/api/desk/echo', status: 200, method: 'POST', body: 'abc'.repeat(100_000) },
  // What a handler does with its context.
  { path: '/api/desk-notes?do=nothing&x=%20', status: 200, headers: { 'x-member': 'ann' } },
  { path: '/api/desk-notes?do=nothing', method: 'HEAD' },
  { path: '/api/desk-notes?do=nothing', headers: { 'if-none-match': '*' } },
  { path: '/api/desk-notes?do=throw', status: 409 },
  { path: '/api/desk-notes?do=throw', status: 409, headers: html },
  { path: '/api/desk-notes?do=return', status: 404 },
  { path: '/api/desk-notes?do=crash', status: 500 },
  { path: '/api/desk-notes?do=crash', status: 500, headers: html },
  { path: '/api/desk-notes?do=redirect', status: 303 },
  { path: '/api/desk-notes?do=data', status: 200 },
  { path: '/api/desk-notes?do=data', status: 200, headers: { accept: 'application/x-ndjson' } },
  { path: '/api/desk-notes?do=cookies', status: 200, headers: { cookie: 'seen=4; old=1; b=2' } },
  { path: '/api/desk-notes?do=cookies', status: 200 },
  { path: '/api/desk-notes?do=stores', status: 200 },
  { path: '/api/desk-notes?do=drop', status: 200 },
  { path: '/api/desk-notes?do=later', status: 200 },
  // `route()`: the program refuses what its schema does not have.
  { path: '/api/desk-notes', status: 400, method: 'POST', headers: json, body: '{"user":1}' },
  {
    path: '/api/desk-notes',
    status: 200,
    method: 'POST',
    headers: json,
    body: '{"user":"ann","items":["a"," b"]}',
  },
  { path: '/api/desk-notes', status: 200, method: 'DELETE' },
  // A page whose loader and action stay, as a document and as the data of a client navigation.
  ...['', '?from=a%26b', '?from=nobody', '?from=old'].flatMap((search): Case[] => [
    { path: `/desk${search}`, headers: html },
    { path: `/desk${search}`, headers: { ...html, 'x-fyrqo-nav': '1' } },
  ]),
  ...['text=+a%0Ab', 'text=', 'text=go'].flatMap((body): Case[] => [
    { path: '/desk', method: 'POST', headers: form, body },
    { path: '/desk', method: 'POST', headers: { ...form, 'x-fyrqo-nav': '1' }, body },
  ]),
  // An island whose values are functions, and which calls code that only a browser runs.
  ...['', '?rows=2', '?rows=5'].map((search): Case => ({ path: `/reads${search}`, headers: html })),
  // A list of a module that the page and an endpoint share. The endpoint, a hook and the action change it in place.
  { path: '/api/shelf', status: 200 },
  { path: '/shelf', headers: html },
  { path: '/api/shelf', status: 201, method: 'POST', headers: json, body: '{"title":"Ulysses"}' },
  { path: '/api/shelf', status: 200 },
  { path: '/shelf', method: 'POST', headers: form, body: 'id=2' },
  { path: '/shelf', headers: { ...html, 'x-fyrqo-nav': '1' } },
  { path: '/shelf', headers: html },
  { path: '/api/shelf', status: 200 },
  // From another site a form is refused before anything runs.
  {
    path: '/desk',
    status: 403,
    method: 'POST',
    headers: { ...form, origin: 'https://other.example' },
    body: 'text=a',
  },
]
