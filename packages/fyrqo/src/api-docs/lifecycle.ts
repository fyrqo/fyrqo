/**
 * Lifecycle on the page: a badge for every status but `live`, and a banner on an operation that is not live, with
 * its deprecated-since and sunset dates (the script adds the time left) and a link to what replaces it.
 */
import { API_STATUSES, type ApiStatus } from '#router/docs'
import type { Lifecycle, Operation } from './model.ts'
import { esc } from './text.ts'

export const STATUS_LABEL: Record<ApiStatus, string> = {
  live: 'Live',
  beta: 'Beta',
  experimental: 'Experimental',
  deprecated: 'Deprecated',
  retired: 'Retired',
}

const NOTE: Record<ApiStatus, string> = {
  live: '',
  beta: 'Beta: it may still change before it is live.',
  experimental: 'Experimental: it may change or go away without notice.',
  deprecated: 'Deprecated: it still works, but plan to move off it.',
  retired: 'Retired: it no longer answers.',
}

/** A status badge; none for `live`. */
export const badge = (status: ApiStatus): string =>
  status === 'live'
    ? ''
    : ` <span class="fq-badge fq-s-${status}">${STATUS_LABEL[status].toLowerCase()}</span>`

/** A date as `<time>`: the day shown, the instant in `datetime`; `when` marks it for the time left. */
export function time(iso: string, when = false): string {
  return `<time${when ? ' class="fq-when"' : ''} datetime="${esc(iso)}">${esc(iso.slice(0, 10))}</time>`
}

/** Where a successor leads: an operation of the page (by id or `METHOD /path`), else a URL; text otherwise. */
export function successorLink(successor: string, ops: Operation[]): string {
  const [m, p] = successor.trim().split(/\s+/)
  const op =
    ops.find((o) => o.op.operationId === successor || o.id === successor) ??
    (p ? ops.find((o) => o.method === m?.toLowerCase() && o.path === p) : undefined)
  if (op)
    return `<a href="#${esc(op.id)}"><code>${esc(op.method.toUpperCase())} ${esc(op.path)}</code></a>`
  return /^(?:https?:\/\/|\/(?!\/))/i.test(successor)
    ? `<a href="${esc(successor)}">${esc(successor)}</a>`
    : `<code>${esc(successor)}</code>`
}

/** The banner of something not live: what its status means, its dates and its successor. */
export function banner(life: Lifecycle, ops: Operation[]): string {
  if (life.status === 'live' && !life.sunset && !life.successor) return ''
  const parts: string[] = []
  if (NOTE[life.status]) parts.push(`<strong>${esc(NOTE[life.status])}</strong>`)
  if (life.since) parts.push(`Deprecated since ${time(life.since)}.`)
  if (life.sunset)
    parts.push(
      `${life.status === 'retired' ? 'Removed' : 'Removed on'} ${time(life.sunset, true)}.`,
    )
  if (life.successor) parts.push(`Use ${successorLink(life.successor, ops)} instead.`)
  if (life.headers && life.status !== 'retired')
    parts.push(
      `Its answers say so in ${[life.since ? '<code>Deprecation</code>' : '', life.sunset ? '<code>Sunset</code>' : ''].filter(Boolean).join(' and ')}.`,
    )
  const role = life.status === 'deprecated' || life.status === 'retired' ? 'warn' : 'info'
  return `<div class="fq-banner fq-${role} fq-s-${life.status}" role="note">${parts.join(' ')}</div>`
}

/** The status filter: one checkbox per status the page has, all on. */
export function statusFilter(present: Set<ApiStatus>): string {
  if (present.size < 2) return ''
  const boxes = API_STATUSES.filter((s) => present.has(s))
    .map(
      (s) =>
        `<label class="fq-chip"><input type="checkbox" value="${s}" checked> <span class="fq-dot fq-s-${s}"></span>${STATUS_LABEL[s]}</label>`,
    )
    .join('')
  return `<fieldset class="fq-status" id="fq-status"><legend>Status</legend>${boxes}</fieldset>`
}
