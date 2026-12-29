/**
 * Elements whose text is no HTML, for the server and the compiler. Not in `./text.ts`, which a browser's bundle takes in:
 * it would keep the pattern.
 */

/** The type of a `<script>` that holds JSON, which no browser runs. */
export const JSON_TYPE = /^application\/(?:ld\+)?json$/i

/** What would end an element whose text is no HTML, and what stands for it there, by what the element holds. */
export const KEPT_OUT = { json: ['<', '\\u003c'], style: ['</', '<\\/'] } as const
