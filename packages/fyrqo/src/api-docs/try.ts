/**
 * The live parts of the page: the environment switcher (the document's `servers`), the credentials dialog (one field
 * per declared security scheme, kept in `sessionStorage` and sent only with "Try it" requests to the chosen
 * environment), and each operation's request builder: a field per parameter, a field per top-level body field kept
 * in step with the JSON, the JSON itself, extra headers, and the real response with status, headers and time.
 */
import { record } from '#config/guards'
import { deref } from '#openapi/types'
import type { Json, Model, Operation } from './model.ts'
import { paramExample, requestBody } from './samples.ts'
import { esc, jsonAttr, jsonBlock } from './text.ts'

const types = (s: Json | undefined): string[] =>
  Array.isArray(s?.type)
    ? s.type.filter((t): t is string => typeof t === 'string')
    : typeof s?.type === 'string'
      ? [s.type]
      : []

const valueText = (v: unknown): string =>
  v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v)

/** One input for a value of a schema: a select for an enum or a boolean, a number field, else text. */
function input(
  name: string,
  schema: Json | undefined,
  value: unknown,
  required: boolean,
  extra = '',
): string {
  const req = `${required ? ' required' : ''}${extra}`
  const t = types(schema)
  const options = Array.isArray(schema?.enum)
    ? schema.enum.map(valueText)
    : t.includes('boolean')
      ? ['true', 'false']
      : undefined
  if (options) {
    const chosen = valueText(value)
    return `<select name="${esc(name)}"${req}>${required ? '' : '<option value=""></option>'}${options
      .map((o) => `<option${o === chosen ? ' selected' : ''}>${esc(o)}</option>`)
      .join('')}</select>`
  }
  const numeric = t.includes('integer') || t.includes('number')
  const array = t.includes('array')
  return `<input name="${esc(name)}"${numeric ? ' type="number" step="any"' : ''}${array ? ' data-array placeholder="a, b"' : ''} value="${esc(array && Array.isArray(value) ? value.map(valueText).join(', ') : valueText(value))}" autocomplete="off"${req}>`
}

/** A body's top-level fields with a plain type: each gets an input that writes into the JSON. */
function bodyFields(model: Model, schema: unknown, value: unknown): string {
  const s = deref(model.doc, schema)
  const props = record(s?.properties) ?? {}
  const required = new Set(Array.isArray(s?.required) ? s.required.map(String) : [])
  const current = record(value) ?? {}
  const fields = Object.entries(props).flatMap(([name, raw]) => {
    const p = deref(model.doc, raw)
    const t = types(p)
    const kind = t.includes('integer') || t.includes('number') ? 'number' : t[0]
    if (
      !p ||
      !(kind === 'string' || kind === 'number' || kind === 'boolean' || Array.isArray(p.enum))
    )
      return []
    return [
      `<label>${esc(name)} <small>${esc(kind ?? 'value')}${required.has(name) ? ' · required' : ''}</small>${input(`field:${name}`, p, current[name], false, ` data-kind="${esc(kind)}"`)}</label>`,
    ]
  })
  return fields.length ? `<div class="fq-grid fq-fields">${fields.join('')}</div>` : ''
}

/** The "Try it" form of an operation. */
export function tryForm(model: Model, o: Operation): string {
  const params = o.params
    .filter((p) => p.in === 'path' || p.in === 'query' || p.in === 'header')
    .map((p) => {
      const required = p.required === true
      return `<label>${esc(p.name)} <small>${esc(p.in)}${required ? ' · required' : ''}</small>${input(`${String(p.in)}:${String(p.name)}`, deref(model.doc, p.schema), paramExample(model.doc, p), required)}</label>`
    })
    .join('')
  const body = requestBody(model.doc, o)
  const media = body
    ? record(record(deref(model.doc, o.op.requestBody)?.content)?.[body.type])
    : undefined
  const bodyPart = body
    ? `${body.json ? bodyFields(model, media?.schema, body.value) : ''}<label>Body <small>${esc(body.type)}</small><textarea name="body" rows="8" spellcheck="false">${body.json ? jsonBlock(body.value) : ''}</textarea></label>`
    : ''
  const security = o.security.map((r) => Object.keys(r))
  return `<details class="fq-try"><summary>Try it</summary><form class="fq-tryf" data-method="${esc(o.method.toUpperCase())}" data-path="${esc(o.path)}" data-security="${jsonAttr(security)}"${body ? ` data-content="${esc(body.type)}"` : ''}>
${params ? `<div class="fq-grid">${params}</div>` : ''}${bodyPart}<label>Headers <small>one per line, <code>Name: value</code></small><textarea name="headers" rows="2" spellcheck="false"></textarea></label>
<div class="fq-actions"><button type="submit" class="fq-btn">Send ${esc(o.method.toUpperCase())}</button><span class="fq-note">to <span class="fq-base">${esc(model.servers[0]?.url ?? '')}</span></span></div>
<div class="fq-out" aria-live="polite"></div>
</form></details>`
}

/** The fields of one security scheme in the credentials dialog. */
function schemeFields(name: string, s: Json): string {
  const field = (key: string, label: string, type = 'password') =>
    `<label>${label}<input name="${esc(key)}" type="${type}" autocomplete="off" spellcheck="false"></label>`
  const scheme = String(s.scheme ?? '').toLowerCase()
  let fields: string
  if (s.type === 'http' && scheme === 'basic')
    fields = field(`${name}.user`, 'Username', 'text') + field(`${name}.pass`, 'Password')
  else if (s.type === 'apiKey' && s.in === 'cookie')
    fields = `<p class="fq-note">A cookie (<code>${esc(s.name)}</code>): the browser sends its own; sign in to the API in this browser.</p>`
  else if (s.type === 'mutualTLS')
    fields = '<p class="fq-note">A client certificate: the browser offers its own.</p>'
  else
    fields = field(
      name,
      s.type === 'apiKey'
        ? `API key <small>${esc(s.in)} <code>${esc(s.name)}</code></small>`
        : 'Token',
    )
  return `<fieldset><legend>${esc(name)}</legend>${typeof s.description === 'string' ? `<p class="fq-note">${esc(s.description)}</p>` : ''}${fields}</fieldset>`
}

/** The credentials dialog; none when the document declares no security scheme. */
export function authDialog(model: Model): string {
  const schemes = Object.entries(model.schemes)
  if (!schemes.length) return ''
  const shapes = Object.fromEntries(
    schemes.map(([n, s]) => [n, { type: s.type, scheme: s.scheme, in: s.in, name: s.name }]),
  )
  return `<dialog id="fq-auth" aria-labelledby="fq-auth-h" data-schemes="${jsonAttr(shapes)}"><form method="dialog" class="fq-authf">
<h2 id="fq-auth-h">Credentials</h2>
<p class="fq-note">Kept in this tab only (<code>sessionStorage</code>), and sent only with your "Try it" requests to the chosen environment.</p>
${schemes.map(([n, s]) => schemeFields(n, s)).join('')}
<div class="fq-actions"><button value="save" class="fq-btn">Save</button><button type="button" class="fq-clear">Forget</button><button value="close" formnovalidate>Close</button></div>
</form></dialog>`
}

/** The environment switcher, from `servers`; none with fewer than two. */
export function envSwitcher(model: Model): string {
  if (model.servers.length < 2) return ''
  return `<label class="fq-field">Environment <select id="fq-env">${model.servers
    .map((s) => `<option value="${esc(s.url)}">${esc(s.description)}</option>`)
    .join('')}</select></label>`
}
