/**
 * What the server and the compiler know of the text in some elements. Not in `./text.ts`, which a browser's bundle takes
 * in: it would keep the pattern.
 */

import { unescapeHtml } from './text.ts'

/** The type of a `<script>` that holds JSON, which no browser runs. */
export const JSON_TYPE = /^application\/(?:ld\+)?json$/i

/** What would end an element whose text is no HTML, and what stands for it there, by what the element holds. */
export const KEPT_OUT = { json: ['<', '\\u003c'], style: ['</', '<\\/'] } as const

/** What an option without a `value` stands for: its text as a browser reads it, white space collapsed. */
export const optionText = (html: string): string =>
  unescapeHtml(html.split(/<[^>]*>/).join(''))
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean)
    .join(' ')
