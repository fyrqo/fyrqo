/** What is language in HTML: one set of rules for the source code that is extracted and for a finished page. */
export const LETTER = /\p{L}/u

/** Elements whose content is never extracted (and that stay as they are inside a sentence). */
export const SKIPPED = new Set([
  'code',
  'pre',
  'kbd',
  'samp',
  'var',
  'script',
  'style',
  'template',
  'math',
])

/** Elements that are part of a sentence: they become numbered tags in its message. */
export const INLINE = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'br',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'img',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
  'wbr',
])

/** Attributes extracted on every element and component. */
export const ATTRIBUTES = new Set([
  'title',
  'alt',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
])

export const META_NAME = /^(description|og:.+|twitter:.+)$/
/** URLs, paths, emails: not language. */
export const NOT_TEXT = /^(\w+:|\/|\.\.?\/|#|www\.|[\w.+-]+@[\w-]+\.)/
