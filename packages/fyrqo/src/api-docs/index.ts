/**
 * The API reference page: one HTML document rendered from the OpenAPI document, styled with
 * Prismora tokens (`--pm-*`, so a Prismora stylesheet themes it), served by both runtimes and
 * exportable as a static file. The only script is the optional "Try it" panel and the search.
 */

import { API_DOCS_GROUPS } from '#config/defaults'
import { escapeHtml } from '#config/text'

type Json = Record<string, unknown>

export interface ApiDocsOptions {
  /** Page title. Default: the document's `info.title`. */
  title?: string
  /** Logo image URL, shown next to the title. */
  logo?: string
  favicon?: string
  /** Send real requests from the page. Default `true`. */
  tryIt?: boolean
  /** Code samples per operation. Default: all three. */
  codeSamples?: ('curl' | 'fetch' | 'client')[]
  /** Group operations by tag (default) or by path. */
  groups?: 'tags' | 'paths'
  theme?: {
    /** `light`, `dark`, or `system` (default). */
    mode?: 'light' | 'dark' | 'system'
    /** Accent color (any CSS color). */
    accent?: string
    /** Extra stylesheet URL (a Prismora theme, your brand). */
    stylesheet?: string
    /** Extra CSS, inlined. */
    css?: string
  }
}

const esc = (v: unknown): string => escapeHtml(String(v ?? ''))

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options'] as const

interface Op {
  method: string
  path: string
  op: Json
  id: string
}

function deref(doc: Json, s: Json | undefined): Json | undefined {
  if (!s || typeof s.$ref !== 'string') return s
  const name = s.$ref.split('/').pop() as string
  return ((doc.components as Json | undefined)?.schemas as Record<string, Json> | undefined)?.[name]
}

const refName = (s: Json | undefined): string | undefined =>
  typeof s?.$ref === 'string' ? (s.$ref.split('/').pop() as string) : undefined

function typeLabel(doc: Json, s: Json | undefined): string {
  if (!s) return 'any'
  const name = refName(s)
  if (name) return name
  if ('const' in s) return JSON.stringify(s.const)
  if (Array.isArray(s.enum)) return s.enum.map((v) => JSON.stringify(v)).join(' | ')
  if (Array.isArray(s.anyOf)) return (s.anyOf as Json[]).map((x) => typeLabel(doc, x)).join(' | ')
  const t = Array.isArray(s.type)
    ? (s.type as string[]).join(' | ')
    : (s.type as string | undefined)
  if (t === 'array') return `${typeLabel(doc, s.items as Json)}[]`
  const fmt = typeof s.format === 'string' ? ` (${s.format})` : ''
  return `${t ?? 'any'}${fmt}`
}

const RULES: [string, (v: unknown) => string][] = [
  ['minLength', (v) => `min length ${v}`],
  ['maxLength', (v) => `max length ${v}`],
  ['minimum', (v) => `≥ ${v}`],
  ['maximum', (v) => `≤ ${v}`],
  ['exclusiveMinimum', (v) => `> ${v}`],
  ['exclusiveMaximum', (v) => `< ${v}`],
  ['minItems', (v) => `min ${v} items`],
  ['maxItems', (v) => `max ${v} items`],
  ['pattern', (v) => `matches ${v}`],
  ['default', (v) => `default ${JSON.stringify(v)}`],
]

/** A schema as an expandable tree of properties. */
function tree(doc: Json, schema: Json | undefined, depth = 0): string {
  const s = deref(doc, schema)
  if (!s || depth > 6) return ''
  const target =
    s.type === 'array' || (Array.isArray(s.type) && s.type.includes('array'))
      ? deref(doc, s.items as Json)
      : s
  const props = (target?.properties ?? {}) as Record<string, Json>
  if (Object.keys(props).length === 0) return ''
  const required = new Set((target?.required ?? []) as string[])
  const rows = Object.entries(props).map(([name, p]) => {
    const inner = deref(doc, p)
    const rules = RULES.filter(([k]) => inner && k in inner).map(([k, f]) => f(inner?.[k]))
    const child = tree(doc, p, depth + 1)
    const head = `<code class="fq-name">${esc(name)}</code> <span class="fq-type">${esc(typeLabel(doc, p))}</span>${required.has(name) ? ' <span class="fq-req">required</span>' : ''}${rules.length ? ` <span class="fq-rules">${esc(rules.join(', '))}</span>` : ''}${inner?.description ? `<p>${esc(inner.description)}</p>` : ''}`
    return child
      ? `<li><details${depth === 0 ? ' open' : ''}><summary>${head}</summary>${child}</details></li>`
      : `<li>${head}</li>`
  })
  return `<ul class="fq-tree">${rows.join('')}</ul>`
}

/** A sample value for a schema (examples, defaults, or a type placeholder). */
function sample(doc: Json, schema: Json | undefined, depth = 0): unknown {
  const s = deref(doc, schema)
  if (!s || depth > 6) return null
  if (Array.isArray(s.examples) && s.examples.length > 0) return s.examples[0]
  if ('default' in s) return s.default
  if ('const' in s) return s.const
  if (Array.isArray(s.enum)) return s.enum[0]
  if (Array.isArray(s.anyOf)) return sample(doc, s.anyOf[0] as Json, depth + 1)
  const t = Array.isArray(s.type) ? s.type[0] : s.type
  switch (t) {
    case 'string':
      return s.format === 'email'
        ? 'user@example.com'
        : s.format === 'uuid'
          ? '123e4567-e89b-12d3-a456-426614174000'
          : s.format === 'date-time'
            ? '2026-01-01T00:00:00Z'
            : s.format === 'date'
              ? '2026-01-01'
              : s.format === 'uri'
                ? 'https://example.com'
                : 'string'
    case 'integer':
    case 'number':
      return typeof s.minimum === 'number' ? s.minimum : 0
    case 'boolean':
      return true
    case 'null':
      return null
    case 'array':
      return [sample(doc, s.items as Json, depth + 1)]
    case 'object': {
      const out: Json = {}
      for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, Json>))
        out[k] = sample(doc, v, depth + 1)
      return out
    }
  }
  return null
}

function samples(doc: Json, o: Op, kinds: ApiDocsOptions['codeSamples'], base: string): string {
  const params = ((o.op.parameters ?? []) as Json[]).filter((p) => p.in === 'path')
  const path = o.path
  const body = (
    (o.op.requestBody as Json | undefined)?.content as Record<string, Json> | undefined
  )?.['application/json']
  const bodyValue = body ? JSON.stringify(sample(doc, body.schema as Json), null, 2) : undefined
  const url = `${base}${path}`
  const out: [string, string][] = []
  for (const kind of kinds ?? ['curl', 'fetch', 'client']) {
    if (kind === 'curl')
      out.push([
        'curl',
        `curl -X ${o.method.toUpperCase()} '${url}'${bodyValue ? ` \\\n  -H 'content-type: application/json' \\\n  -d '${bodyValue.replace(/'/g, "'\\''")}'` : ''}`,
      ])
    if (kind === 'fetch')
      out.push([
        'fetch',
        `const res = await fetch('${url}', {\n  method: '${o.method.toUpperCase()}',${bodyValue ? `\n  headers: { 'content-type': 'application/json' },\n  body: JSON.stringify(${bodyValue.replace(/\n/g, '\n  ')}),` : ''}\n})\nconst data = await res.json()`,
      ])
    if (kind === 'client') {
      const args: string[] = []
      if (params.length > 0)
        args.push(`params: { ${params.map((p) => `${p.name}: '…'`).join(', ')} }`)
      if (bodyValue) args.push(`body: ${bodyValue.replace(/\n/g, '\n  ')}`)
      out.push([
        'client',
        `import { createClient } from 'fyrqo/client'\n\nconst api = createClient()\nconst data = await api.${o.method}('${path}'${args.length ? `, { ${args.join(', ')} }` : ''})`,
      ])
    }
  }
  if (out.length === 0) return ''
  return `<div class="fq-samples">${out
    .map(
      ([label, code], i) =>
        `<details${i === 0 ? ' open' : ''} name="s-${esc(o.id)}"><summary>${label}</summary><pre><code>${esc(code)}</code></pre></details>`,
    )
    .join('')}</div>`
}

function tryPanel(o: Op, doc: Json): string {
  const params = (o.op.parameters ?? []) as Json[]
  const body = (
    (o.op.requestBody as Json | undefined)?.content as Record<string, Json> | undefined
  )?.['application/json']
  const fields = params
    .map(
      (p) =>
        `<label>${esc(p.name)} <small>${esc(p.in)}${p.required ? ', required' : ''}</small><input name="${esc(p.in)}:${esc(p.name)}"${p.required ? ' required' : ''} autocomplete="off"></label>`,
    )
    .join('')
  const bodyField = body
    ? `<label>Body <small>application/json</small><textarea name="body" rows="6" spellcheck="false">${esc(JSON.stringify(sample(doc, body.schema as Json), null, 2))}</textarea></label>`
    : ''
  return `<details class="fq-try"><summary>Try it</summary><form data-method="${esc(o.method.toUpperCase())}" data-path="${esc(o.path)}">${fields}${bodyField}<label>Headers <small>one per line, name: value</small><textarea name="headers" rows="2" spellcheck="false"></textarea></label><button type="submit">Send ${esc(o.method.toUpperCase())}</button><output aria-live="polite"></output></form></details>`
}

function operation(doc: Json, o: Op, options: ApiDocsOptions, base: string): string {
  const op = o.op
  const params = (op.parameters ?? []) as Json[]
  const security = op.security as Json[] | undefined
  const schemes = ((doc.components as Json | undefined)?.securitySchemes ?? {}) as Record<
    string,
    Json
  >
  const body =
    ((op.requestBody as Json | undefined)?.content as Record<string, Json> | undefined) ?? {}
  const responses = (op.responses ?? {}) as Record<string, Json>
  const paramRows = params
    .map(
      (p) =>
        `<tr><td><code>${esc(p.name)}</code></td><td>${esc(p.in)}</td><td>${esc(typeLabel(doc, p.schema as Json))}</td><td>${p.required ? 'yes' : 'no'}</td><td>${esc(p.description ?? '')}</td></tr>`,
    )
    .join('')
  const auth =
    security && security.length > 0
      ? `<p class="fq-auth">Requires ${security
          .flatMap((req) => Object.keys(req))
          .map((name) => {
            const sc = schemes[name]
            const how =
              sc?.type === 'http'
                ? `${String(sc.scheme ?? '')} auth`
                : sc?.type === 'apiKey'
                  ? `API key in ${String(sc.in)} \`${String(sc.name)}\``
                  : String(sc?.type ?? '')
            return `<strong>${esc(name)}</strong> (${esc(how)})`
          })
          .join(' or ')}.</p>`
      : ''
  return `<section class="fq-op" id="${esc(o.id)}" data-search="${esc(`${o.method} ${o.path} ${op.summary ?? ''} ${((op.tags ?? []) as string[]).join(' ')}`.toLowerCase())}">
<h3><span class="fq-m fq-m-${esc(o.method)}">${esc(o.method.toUpperCase())}</span> <code>${esc(o.path)}</code>${op.deprecated ? ' <span class="fq-dep">deprecated</span>' : ''}</h3>
${op.summary ? `<p class="fq-sum">${esc(op.summary)}</p>` : ''}${op.description ? `<p>${esc(op.description)}</p>` : ''}${auth}
${paramRows ? `<h4>Parameters</h4><div class="fq-scroll"><table><thead><tr><th>Name</th><th>In</th><th>Type</th><th>Required</th><th>Description</th></tr></thead><tbody>${paramRows}</tbody></table></div>` : ''}
${Object.entries(body)
  .map(
    ([type, c]) =>
      `<h4>Request body <small>${esc(type)}${(op.requestBody as Json).required ? ', required' : ''}</small></h4><p class="fq-type">${esc(typeLabel(doc, c.schema as Json))}</p>${tree(doc, c.schema as Json)}`,
  )
  .join('')}
<h4>Responses</h4>${Object.entries(responses)
    .map(([code, r]) => {
      const content = (r.content ?? {}) as Record<string, Json>
      const [type, c] = Object.entries(content)[0] ?? []
      return `<details class="fq-res"${/^2/.test(code) ? ' open' : ''}><summary><span class="fq-code fq-c${esc(code[0])}">${esc(code)}</span> ${esc(r.description ?? '')}${type ? ` <small>${esc(type)} · ${esc(typeLabel(doc, c?.schema as Json))}</small>` : ''}</summary>${c ? `${tree(doc, c.schema as Json)}<pre><code>${esc(JSON.stringify(sample(doc, c.schema as Json), null, 2))}</code></pre>` : ''}</details>`
    })
    .join('')}
${samples(doc, o, options.codeSamples, base)}
${options.tryIt === false ? '' : tryPanel(o, doc)}
</section>`
}

const CSS = `
:root{color-scheme:light dark;--fq-accent:var(--pm-accent-9,oklch(70% 0.19 48));--fq-bg:var(--pm-neutral-1,light-dark(oklch(99% 0.004 60),oklch(17% 0.012 50)));--fq-panel:var(--pm-neutral-2,light-dark(oklch(97% 0.006 60),oklch(21% 0.014 50)));--fq-line:var(--pm-neutral-6,light-dark(oklch(89% 0.01 60),oklch(32% 0.015 50)));--fq-text:var(--pm-neutral-12,light-dark(oklch(22% 0.015 50),oklch(94% 0.008 60)));--fq-muted:var(--pm-neutral-11,light-dark(oklch(45% 0.015 50),oklch(74% 0.012 60)));--fq-font:var(--pm-font-body,system-ui,sans-serif);--fq-mono:var(--pm-font-mono,ui-monospace,monospace)}
*{box-sizing:border-box}body{margin:0;background:var(--fq-bg);color:var(--fq-text);font:15px/1.55 var(--fq-font)}
a{color:inherit}code,pre,textarea{font-family:var(--fq-mono);font-size:.9em}
.fq-skip{position:absolute;left:-999px}.fq-skip:focus{left:1rem;top:1rem;z-index:9;background:var(--fq-panel);padding:.5rem}
.fq{display:grid;grid-template-columns:minmax(0,17rem) minmax(0,1fr);min-height:100vh}
.fq-side{position:sticky;top:0;height:100vh;overflow:auto;padding:1.25rem;border-right:1px solid var(--fq-line);background:var(--fq-panel)}
.fq-side h1{font-size:1.1rem;margin:0 0 1rem;display:flex;gap:.5rem;align-items:center}.fq-side img{height:1.5rem}
.fq-side input{width:100%;padding:.5rem .6rem;border:1px solid var(--fq-line);border-radius:.5rem;background:var(--fq-bg);color:inherit}
.fq-side nav h2{font-size:.75rem;text-transform:uppercase;letter-spacing:.06em;color:var(--fq-muted);margin:1.25rem 0 .4rem}
.fq-side ul{list-style:none;margin:0;padding:0}.fq-side li a{display:flex;gap:.5rem;padding:.25rem .4rem;border-radius:.4rem;text-decoration:none;font-size:.88rem;overflow-wrap:anywhere}
.fq-side li a:hover,.fq-side li a:focus-visible{background:var(--fq-bg)}
main{padding:2rem clamp(1rem,4vw,3rem);max-width:62rem}
.fq-intro h1{margin:0 0 .25rem}.fq-intro .fq-v{color:var(--fq-muted)}
.fq-op{border-top:1px solid var(--fq-line);padding:1.5rem 0;scroll-margin-top:1rem}
.fq-op h3{margin:0 0 .4rem;display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;font-size:1.05rem}
.fq-m{font:700 .72rem/1 var(--fq-mono);padding:.3rem .45rem;border-radius:.35rem;color:#fff;background:oklch(50% 0.02 250)}
.fq-m-get{background:oklch(48% 0.13 250)}.fq-m-post{background:oklch(47% 0.13 150)}.fq-m-put,.fq-m-patch{background:oklch(50% 0.14 70)}.fq-m-delete{background:oklch(50% 0.17 25)}
.fq-sum{font-weight:600}.fq-dep{color:oklch(55% 0.17 25);font-size:.8rem}.fq-auth{color:var(--fq-muted)}
.fq-type{color:var(--fq-muted);font-family:var(--fq-mono);font-size:.85em}.fq-req{color:oklch(55% 0.17 25);font-size:.8em}.fq-rules{color:var(--fq-muted);font-size:.8em}
.fq-tree{list-style:none;padding-left:1rem;margin:.25rem 0;border-left:1px solid var(--fq-line)}.fq-tree p{margin:.1rem 0 .3rem;color:var(--fq-muted)}
.fq-scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.9rem}th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid var(--fq-line)}
details>summary{cursor:pointer}pre{background:var(--fq-panel);border:1px solid var(--fq-line);border-radius:.5rem;padding:.75rem;overflow:auto}
.fq-code{font-family:var(--fq-mono);font-weight:700}.fq-c2{color:oklch(55% 0.14 150)}.fq-c4,.fq-c5{color:oklch(57% 0.17 25)}
.fq-samples{display:flex;flex-wrap:wrap;gap:.25rem 1rem;margin-top:1rem}.fq-samples details{flex:1 1 100%}.fq-samples summary{font-weight:600}
.fq-try{margin-top:1rem;border:1px solid var(--fq-line);border-radius:.6rem;padding:.6rem .9rem;background:var(--fq-panel)}.fq-try summary{font-weight:600;color:var(--fq-accent)}
.fq-try form{display:grid;gap:.6rem;margin-top:.6rem}.fq-try label{display:grid;gap:.2rem;font-size:.88rem}
.fq-try input,.fq-try textarea{padding:.45rem;border:1px solid var(--fq-line);border-radius:.4rem;background:var(--fq-bg);color:inherit}
.fq-try button{justify-self:start;padding:.5rem .9rem;border:0;border-radius:.45rem;background:var(--fq-accent);color:#160c05;font-weight:700;cursor:pointer}
.fq-try output{white-space:pre-wrap;font-family:var(--fq-mono);font-size:.85rem}
:focus-visible{outline:2px solid var(--fq-accent);outline-offset:2px}[hidden]{display:none!important}
@media (max-width:52rem){.fq{grid-template-columns:1fr}.fq-side{position:static;height:auto;border-right:0;border-bottom:1px solid var(--fq-line)}}
`

const SCRIPT = `(()=>{const q=document.getElementById('fq-q');addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='k'){e.preventDefault();q.focus()}});q.addEventListener('input',()=>{const t=q.value.trim().toLowerCase();for(const s of document.querySelectorAll('.fq-op')){const hit=!t||s.dataset.search.includes(t);s.hidden=!hit;const l=document.querySelector('.fq-side a[href="#'+s.id+'"]');if(l)l.parentElement.hidden=!hit}});for(const f of document.querySelectorAll('.fq-try form'))f.addEventListener('submit',async e=>{e.preventDefault();const o=f.querySelector('output');const d=new FormData(f);let p=f.dataset.path;const u=new URLSearchParams();const h=new Headers();for(const[k,v]of d){if(!v)continue;const[i,n]=k.split(':');if(i==='path')p=p.replace('{'+n+'}',encodeURIComponent(v));else if(i==='query')u.append(n,v);else if(i==='header')h.set(n,v)}for(const l of String(d.get('headers')||'').split('\\n')){const i=l.indexOf(':');if(i>0)h.set(l.slice(0,i).trim(),l.slice(i+1).trim())}const init={method:f.dataset.method,headers:h};const b=d.get('body');if(b&&f.dataset.method!=='GET'){h.set('content-type','application/json');init.body=b}o.textContent='…';try{const t0=performance.now();const r=await fetch(p+(u.size?'?'+u:''),init);const txt=await r.text();let body=txt;try{body=JSON.stringify(JSON.parse(txt),null,2)}catch{}o.textContent=r.status+' '+r.statusText+' · '+Math.round(performance.now()-t0)+' ms\\n'+[...r.headers].map(([k,v])=>k+': '+v).join('\\n')+'\\n\\n'+body}catch(err){o.textContent=String(err)}})})()`

/** The API reference page for an OpenAPI document. */
export function renderApiDocs(doc: Json, options: ApiDocsOptions = {}): string {
  const info = (doc.info ?? {}) as Json
  const title = options.title ?? String(info.title ?? 'API')
  const base = String(((doc.servers as Json[] | undefined)?.[0]?.url as string | undefined) ?? '')
  const ops: Op[] = []
  for (const [path, item] of Object.entries((doc.paths ?? {}) as Record<string, Json>))
    for (const method of METHODS) {
      const op = item[method] as Json | undefined
      if (op)
        ops.push({
          method,
          path,
          op,
          id: String(op.operationId ?? `${method}-${path}`).replace(/[^\w-]/g, '-'),
        })
    }
  const groups = new Map<string, Op[]>()
  for (const o of ops) {
    const key =
      (options.groups ?? API_DOCS_GROUPS) === 'paths'
        ? `/${o.path.split('/').filter(Boolean).slice(0, 2).join('/')}`
        : (((o.op.tags ?? []) as string[])[0] ?? 'Endpoints')
    groups.set(key, [...(groups.get(key) ?? []), o])
  }
  const nav = [...groups]
    .map(
      ([g, list]) =>
        `<h2>${esc(g)}</h2><ul>${list.map((o) => `<li><a href="#${esc(o.id)}"><span class="fq-m fq-m-${esc(o.method)}">${esc(o.method.toUpperCase())}</span><span>${esc(o.op.summary ?? o.path)}</span></a></li>`).join('')}</ul>`,
    )
    .join('')
  const body = [...groups]
    .map(
      ([g, list]) =>
        `<h2>${esc(g)}</h2>${list.map((o) => operation(doc, o, options, base)).join('')}`,
    )
    .join('')
  const mode = options.theme?.mode ?? 'system'
  const scheme = mode === 'system' ? 'light dark' : mode
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${scheme}">
<meta name="description" content="${esc(info.summary ?? info.description ?? `${title} reference`)}">
<title>${esc(title)}</title>
${options.favicon ? `<link rel="icon" href="${esc(options.favicon)}">` : ''}
${options.theme?.stylesheet ? `<link rel="stylesheet" href="${esc(options.theme.stylesheet)}">` : ''}
<style>${CSS}:root{color-scheme:${scheme}}${options.theme?.accent ? `:root{--fq-accent:${options.theme.accent}}` : ''}${options.theme?.css ?? ''}</style>
</head>
<body>
<a class="fq-skip" href="#fq-main">Skip to the reference</a>
<div class="fq">
<aside class="fq-side">
<h1>${options.logo ? `<img src="${esc(options.logo)}" alt="">` : ''}${esc(title)}</h1>
<label for="fq-q" class="fq-skip">Search operations</label>
<input id="fq-q" type="search" placeholder="Search (Ctrl K)" autocomplete="off">
<nav aria-label="Operations">${nav}</nav>
</aside>
<main id="fq-main">
<header class="fq-intro"><h1>${esc(title)}</h1><p class="fq-v">Version ${esc(info.version)} · OpenAPI ${esc(doc.openapi)}</p>${info.description ? `<p>${esc(info.description)}</p>` : ''}</header>
${body || '<p>No endpoints are documented yet. Add <code>route()</code> specs to your <code>+server.ts</code> files.</p>'}
</main>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`
}
