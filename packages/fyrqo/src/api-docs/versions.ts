/**
 * Versions on the page: the switcher across path versions (`/v1`, `/v2`), and the changelog between each version
 * and the next, from `fyrqo api diff`'s comparison, with breaking changes marked.
 */
import { type ApiChange, diffDocuments } from '#openapi/diff'
import type { Json, Model } from './model.ts'
import { esc } from './text.ts'

/**
 * The operations of one version the page shows (hidden ones stay out), each path with its version segment as
 * `{version}`: versions compare path by path.
 */
export function versionDocument(model: Model, segment: string): Json {
  const paths: Record<string, Json> = {}
  for (const o of model.ops) {
    if (o.version !== segment) continue
    const path = o.path
      .split('/')
      .map((s) => (s === segment ? '{version}' : s))
      .join('/')
    paths[path] ??= {}
    const item = paths[path]
    if (item) item[o.method] = { ...o.op, parameters: o.params }
  }
  return { ...model.doc, paths }
}

/** The changes from each version to the next, newest first. */
export function versionChanges(model: Model): { from: string; to: string; changes: ApiChange[] }[] {
  const out: { from: string; to: string; changes: ApiChange[] }[] = []
  for (let i = 1; i < model.versions.length; i++) {
    const from = model.versions[i - 1]?.segment
    const to = model.versions[i]?.segment
    if (from === undefined || to === undefined) continue
    out.push({
      from,
      to,
      changes: diffDocuments(versionDocument(model, from), versionDocument(model, to)),
    })
  }
  return out.reverse()
}

/** The version switcher; none with fewer than two versions. */
export function versionSwitcher(model: Model): string {
  if (model.versions.length < 2) return ''
  const chosen = model.defaultVersion ?? model.versions.at(-1)?.segment
  const options = model.versions
    .map(
      (v) =>
        `<option value="${esc(v.segment)}"${v.segment === chosen ? ' selected' : ''}>${esc(v.segment)}</option>`,
    )
    .join('')
  return `<label class="fq-field">Version <select id="fq-ver" data-default="${esc(chosen)}">${options}<option value="">All</option></select></label>`
}

/** How a version is picked when the document says (`x-fyrqo-version`): by path, or by a header. */
export function versionNote(model: Model): string {
  if (model.versions.length === 0 || !model.versionHeader) return ''
  const example = model.versions.at(-1)?.value ?? ''
  return `<p class="fq-note">Pick a version by its path, or send <code>${esc(model.versionHeader)}: ${esc(example)}</code> to the path without it${model.defaultVersion ? `; without the header, ${esc(model.defaultVersion)} answers` : ''}.</p>`
}

/** The Changelog section: each pair of versions, its breaking changes marked and first. */
export function changelog(model: Model): string {
  const pairs = versionChanges(model)
  if (pairs.length === 0) return ''
  const body = pairs
    .map(({ from, to, changes }) => {
      const breaking = changes.filter((c) => c.breaking).length
      const id = `changes-${from}-${to}`.replace(/[^\w-]+/g, '-')
      const list = changes.length
        ? `<ul class="fq-changes">${[...changes]
            .sort((a, b) => Number(b.breaking) - Number(a.breaking))
            .map(
              (c) =>
                `<li>${c.breaking ? '<span class="fq-badge fq-break">breaking</span>' : '<span class="fq-badge fq-ok">compatible</span>'} <code>${esc(c.at)}</code>: ${esc(c.change)}</li>`,
            )
            .join('')}</ul>`
        : '<p>No changes.</p>'
      return `<section class="fq-pair" id="${esc(id)}"><h3>${esc(from)} → ${esc(to)}</h3><p class="fq-note">${breaking} breaking, ${changes.length - breaking} compatible</p>${list}</section>`
    })
    .join('')
  // Searched by its name and versions (not by what changed, which would list it beside each operation found).
  const words = new Set(pairs.flatMap(({ from, to }) => [from, to]))
  const search = `changelog versions ${[...words].join(' ')}`.toLowerCase()
  return `<section class="fq-part" id="changelog" data-search="${esc(search)}" aria-labelledby="changelog-h"><h2 id="changelog-h">Changelog</h2>${body}</section>`
}
