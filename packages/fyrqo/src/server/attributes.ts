/** What values become in the attributes of an element. */
import { cssProperty, unescapeHtml } from '#config/text'

/**
 * Keys a spread never writes as attributes: events in any case (`onClick` is a handler, and `onclick: "…"` from data
 * would be script, so it is dropped as React does), and names HTML has no attribute for (space, quotes, `<>/=`,
 * controls), which would break out of the tag.
 */
export const NOT_ATTRIBUTE = /^on.|[\s"'<>/=\p{Cc}]|^$/iu

/** The classes of a list, or of an object whose values say whether each is there. */
export const classText = (v: object): string =>
  Array.isArray(v)
    ? v.filter(Boolean).join(' ')
    : Object.entries(v)
        .filter(([, on]) => on)
        .map(([name]) => name)
        .join(' ')

/** The declarations of a style object. */
export const styleText = (v: object): string =>
  Object.entries(v)
    .filter(([, value]) => value != null && value !== false)
    .map(([name, value]) => `${cssProperty(name)}:${value}`)
    .join(';')

/** What an option without a `value` stands for: its text as a browser reads it, white space collapsed. */
export const optionText = (html: string): string =>
  unescapeHtml(html.split(/<[^>]*>/).join(''))
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean)
    .join(' ')
