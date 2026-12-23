/** A local, script-free review surface. No editor code is bundled into a page or production server. */
import { I18N_EDIT_BYTES } from '#config/defaults-i18n'
import { escapeHtml as html } from '#config/text'
import type { ResolvedI18n } from '../config.ts'
import { check, checkpoint } from './drafts.ts'
import { readCatalog } from './index.ts'
import { pluralRule } from './plural.ts'
import { entryKey, type PoEntry } from './po.ts'

const headers = {
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'unsafe-inline'",
  'cross-origin-resource-policy': 'same-origin',
  // Not `no-referrer`: under it a browser sends `Origin: null` with this page's own forms, which are then refused.
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
}
const failure = (status: number, text: string) => new Response(text, { status, headers })
const draft = (e: PoEntry) => e.flags.some((f) => f === 'ai' || f === 'fuzzy')
const revision = (e: PoEntry) => Bun.hash(JSON.stringify(e)).toString(36)
const labels = (entry: PoEntry, categories: string[]) =>
  entry.msgid_plural === undefined ? ['Translation'] : categories

function row(entry: PoEntry, categories: string[]): string {
  const state = draft(entry)
    ? 'Needs review'
    : entry.flags.includes('rejected')
      ? 'Rejected'
      : entry.msgstr.every(Boolean)
        ? 'Approved'
        : 'Missing'
  const inputs = labels(entry, categories)
    .map(
      (label, i) =>
        `<label>${html(label)}<textarea dir="auto" name="text" rows="2">${html(entry.msgstr[i] ?? '')}</textarea></label>`,
    )
    .join('')
  return `<form method="post"><input type="hidden" name="revision" value="${revision(entry)}">
<small>${state} · ${html(entry.msgctxt ?? entry.references[0] ?? '')}</small>
<p dir="auto">${html(entry.msgid)}${entry.msgid_plural ? `<br>${html(entry.msgid_plural)}` : ''}</p>
${inputs}<button name="action" value="approve">${draft(entry) ? 'Approve' : 'Save'}</button>
${draft(entry) ? '<button name="action" value="reject">Reject</button>' : ''}</form>`
}

function page(i: ResolvedI18n, locale: string, entries: PoEntry[], categories: string[]) {
  const tabs = i.locales.map(
    (l) =>
      `<a ${l === locale ? 'aria-current="page"' : ''} href="?locale=${encodeURIComponent(l)}">${html(l)}</a>`,
  )
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Translations</title>
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:1rem/1.5 system-ui;max-width:45rem;margin:auto;padding:1rem;overflow-wrap:anywhere}
form{border-block-start:1px solid GrayText;margin-block:1rem;padding-block:1rem}
textarea{box-sizing:border-box;display:block;width:100%;padding:.6rem;font:inherit;margin-block:.3rem .8rem}
button,a{display:inline-block;padding:.6rem;font:inherit}a[aria-current]{font-weight:bold;text-decoration-thickness:.2em}
</style><main><h1>Translations</h1><nav>${tabs.join(' ')}</nav>
${entries.length ? entries.map((e) => row(e, categories)).join('') : '<p>No source messages need translation in this language.</p>'}</main></html>`,
    { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } },
  )
}

/** Serve the editor only to a direct loopback peer with a loopback Host. Mutations require a same-origin form. */
export async function translationEditor(
  i: ResolvedI18n,
  request: Request,
  address: string | undefined,
): Promise<Response> {
  const url = new URL(request.url)
  if (
    !i.editor ||
    !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '') ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    request.headers.has('forwarded') ||
    request.headers.has('x-forwarded-for') ||
    request.headers.get('sec-fetch-site') === 'cross-site'
  )
    return failure(403, 'Local editor only')
  const locale = url.searchParams.get('locale') ?? i.locales.find((l) => l !== i.source) ?? i.source
  if (!i.locales.includes(locale)) return failure(400, 'Unknown locale')
  const categories = pluralRule(i.metadata[locale]?.pluralLocale ?? locale).categories
  if (request.method === 'GET')
    return page(
      i,
      locale,
      readCatalog(i, locale).entries.filter((e) => !e.obsolete),
      categories,
    )
  if (request.method !== 'POST') return failure(405, 'Use GET or POST')
  if (
    request.headers.get('origin') !== url.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded'
  )
    return failure(403, 'Same-origin forms only')
  const size = Number(request.headers.get('content-length'))
  if (!Number.isSafeInteger(size) || size <= 0 || size > I18N_EDIT_BYTES)
    return failure(413, 'Form too large')
  const data = new URLSearchParams(await request.text())
  const file = readCatalog(i, locale)
  const entry = file.entries.find((e) => !e.obsolete && revision(e) === data.get('revision'))
  if (!entry) return failure(409, 'The catalog changed. Reload before editing.')
  const action = data.get('action')
  if (action === 'reject' && draft(entry)) {
    entry.msgstr = entry.msgstr.map(() => '')
    entry.flags.push('rejected')
  } else if (action === 'approve') {
    const message = {
      key: entryKey(entry),
      msgid: entry.msgid,
      notes: entry.notes,
      references: entry.references,
      ...(entry.msgid_plural !== undefined ? { plural: entry.msgid_plural } : {}),
    }
    try {
      entry.msgstr = check(
        { message, entry },
        data.getAll('text').map((text) => text.replaceAll('\r\n', '\n')),
        categories.length,
        i.protect,
        i.ai?.glossary,
      )
    } catch {
      return failure(422, 'Check all forms, placeholders, markup and protected terms.')
    }
    entry.flags = entry.flags.filter((f) => f !== 'rejected')
  } else return failure(400, 'Invalid action')
  entry.flags = entry.flags.filter((f) => f !== 'ai' && f !== 'fuzzy' && !f.startsWith('ai-model='))
  delete entry.previous
  checkpoint(i, locale, file, false)()
  return new Response(null, {
    status: 303,
    headers: { ...headers, location: `?locale=${encodeURIComponent(locale)}` },
  })
}
