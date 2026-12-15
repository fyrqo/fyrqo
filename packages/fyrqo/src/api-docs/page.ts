/**
 * The page's parts around the operations: the sidebar's search, status filter and nested navigation; the group
 * sections; the introduction; webhooks; and the top bar with the service, version and environment switchers, the
 * credentials button and the color scheme toggle.
 */
import type { ApiStatus } from '#router'
import { badge, banner, statusFilter } from './lifecycle.ts'
import { type Group, type Lifecycle, type Model, type Operation, slug } from './model.ts'
import { type OperationContext, operation, schemeText } from './operation.ts'
import { schemaId, schemasSection } from './schema.ts'
import { esc, prose, safeHref } from './text.ts'
import { envSwitcher } from './try.ts'
import { versionNote, versionSwitcher } from './versions.ts'

/** Another service's reference page, for the service switcher. */
export interface ServiceLink {
  title: string
  href: string
  current?: boolean
}

/** A group's anchor. */
export const groupId = (g: Group): string => `g-${slug(g.key)}`

const link = (o: Operation, label: string, method = o.method.toUpperCase()): string =>
  `<li><a href="#${esc(o.id)}"><span class="fq-m fq-m-${esc(o.method)}">${esc(method)}</span><span class="fq-l">${esc(label)}</span>${o.life.status === 'live' ? '' : `<span class="fq-dot fq-s-${o.life.status}" title="${o.life.status}"></span>`}</a></li>`

const opLink = (o: Operation): string =>
  link(o, typeof o.op.summary === 'string' && o.op.summary ? o.op.summary : o.path)

/** Whether a group has anything to show. */
const filled = (g: Group): boolean => g.ops.length > 0 || g.children.some(filled)

function navGroup(g: Group): string {
  if (!filled(g)) return ''
  const ops = g.ops.map(opLink).join('')
  return `<li><details open><summary>${esc(g.name)}${g.life ? badge(g.life.status) : ''}</summary><ul>${ops}${g.children.map(navGroup).join('')}</ul></details></li>`
}

/** The sidebar's navigation: operations by group, then webhooks, schemas and the changelog. */
function nav(model: Model, hasChangelog: boolean): string {
  const top = model.root.ops.map(opLink).join('')
  const groups = model.root.children.map(navGroup).join('')
  const webhooks = model.webhooks.length
    ? `<li><details open><summary>Webhooks</summary><ul>${model.webhooks.map((w) => link(w, w.path, 'EVENT')).join('')}</ul></details></li>`
    : ''
  const schemas = model.schemas.length
    ? `<li><details><summary>Schemas</summary><ul>${model.schemas.map(([n]) => `<li><a href="#${esc(schemaId(n))}"><span class="fq-l">${esc(n)}</span></a></li>`).join('')}</ul></details></li>`
    : ''
  const log = hasChangelog
    ? '<li><a href="#changelog"><span class="fq-l">Changelog</span></a></li>'
    : ''
  return `<nav class="fq-nav" aria-label="Reference"><ul>${top}${groups}${webhooks}${schemas}${log}</ul></nav>`
}

/** The sidebar: search, the status filter and the navigation. */
export function sidebar(model: Model, hasChangelog: boolean): string {
  const statuses = new Set<ApiStatus>([...model.ops, ...model.webhooks].map((o) => o.life.status))
  return `<aside class="fq-side" aria-label="Contents"><details class="fq-menu" open><summary>Contents</summary>
<div class="fq-search"><label for="fq-q" class="fq-sr">Search operations, schemas and webhooks</label><input id="fq-q" type="search" placeholder="Search" autocomplete="off" aria-describedby="fq-count"><kbd aria-hidden="true">/</kbd></div>
<p id="fq-count" class="fq-sr" aria-live="polite"></p>
${statusFilter(statuses)}${nav(model, hasChangelog)}
</details></aside>`
}

/** A group: its heading, description and lifecycle, its operations, then its subgroups. */
export function groupSection(ctx: OperationContext, g: Group, outer?: Lifecycle): string {
  if (!filled(g)) return ''
  const life = g.life ?? outer
  const level = Math.min(g.depth + 1, 5)
  const id = groupId(g)
  return `<section class="fq-group" id="${esc(id)}" aria-labelledby="${esc(id)}-h">
<h${level} class="fq-group-h" id="${esc(id)}-h">${esc(g.name)}${g.life ? badge(g.life.status) : ''}<a class="fq-perma" href="#${esc(id)}" aria-label="Link to ${esc(g.name)}">#</a></h${level}>
${prose(g.description, 'fq-lead')}${g.life ? banner(g.life, ctx.model.ops) : ''}${g.ops.map((o) => operation(ctx, o, level + 1, false, life)).join('')}${g.children.map((c) => groupSection(ctx, c, life)).join('')}
</section>`
}

/** The webhooks the API sends. */
export function webhooksSection(ctx: OperationContext): string {
  if (!ctx.model.webhooks.length) return ''
  return `<section class="fq-part" id="webhooks" aria-labelledby="webhooks-h"><h2 id="webhooks-h">Webhooks</h2><p class="fq-lead">Requests this API sends to your endpoints.</p>${ctx.model.webhooks.map((w) => operation(ctx, w, 3, true)).join('')}</section>`
}

/** The introduction: title, version, description, environments, security schemes, how versions are picked. */
export function intro(model: Model, title: string): string {
  const info = model.info
  const meta = [
    info.version ? `Version ${esc(info.version)}` : '',
    model.doc.openapi ? `OpenAPI ${esc(model.doc.openapi)}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const servers = model.servers.length
    ? `<h2 class="fq-sub">Environments</h2><ul class="fq-servers">${model.servers.map((s) => `<li><code>${esc(s.url)}</code>${s.description !== s.url ? ` ${esc(s.description)}` : ''}</li>`).join('')}</ul>`
    : ''
  const schemes = Object.entries(model.schemes)
  const auth = schemes.length
    ? `<h2 class="fq-sub">Authentication</h2><ul class="fq-servers">${schemes.map(([n, s]) => `<li><strong>${esc(n)}</strong>: ${schemeText(s)}</li>`).join('')}</ul>`
    : ''
  return `<header class="fq-intro" id="top"><h1>${esc(title)}</h1>${meta ? `<p class="fq-meta">${meta}</p>` : ''}${prose(info.summary, 'fq-lead')}${prose(info.description)}${prose(model.root.description)}${servers}${auth}${versionNote(model)}</header>`
}

/** The top bar: title, then the switchers, the credentials button and the color scheme toggle. */
export function topBar(
  model: Model,
  title: string,
  logo: string | undefined,
  services: readonly ServiceLink[],
  toggle: boolean,
  credentials: boolean,
): string {
  const current = services.find((s) => s.current)
  const serviceMenu =
    services.length > 1
      ? `<details class="fq-svc"><summary><span class="fq-sr">Service: </span>${esc(current?.title ?? title)}</summary><nav aria-label="Services"><ul>${services.map((s) => `<li><a href="${esc(safeHref(s.href))}"${s.current ? ' aria-current="page"' : ''}>${esc(s.title)}</a></li>`).join('')}</ul></nav></details>`
      : ''
  const auth =
    credentials && Object.keys(model.schemes).length
      ? '<button type="button" id="fq-auth-open" class="fq-btn2" hidden>Credentials</button>'
      : ''
  const theme = toggle
    ? '<button type="button" id="fq-theme" class="fq-btn2" hidden><span class="fq-to-dark"><span aria-hidden="true">☾</span> <span class="fq-tl">Dark theme</span></span><span class="fq-to-light"><span aria-hidden="true">☀</span> <span class="fq-tl">Light theme</span></span></button>'
    : ''
  return `<header class="fq-top"><a class="fq-brand" href="#top">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<span>${esc(title)}</span></a>${serviceMenu}<div class="fq-tools">${versionSwitcher(model)}${envSwitcher(model)}${auth}</div>${theme}</header>`
}

/** Everything in `<main>`: the introduction, the groups, webhooks, schemas and the changelog. */
export function mainContent(ctx: OperationContext, title: string, log: string): string {
  const { model } = ctx
  const ops = model.root.ops.map((o) => operation(ctx, o, 2)).join('')
  const groups = model.root.children.map((g) => groupSection(ctx, g)).join('')
  const empty =
    !ops && !groups
      ? '<p>No endpoints are documented yet. Add <code>route()</code> specs to your <code>+server.ts</code> files.</p>'
      : ''
  return `${intro(model, title)}${ops}${groups}${empty}${webhooksSection(ctx)}${schemasSection(model.doc, model.schemas)}${log}`
}
