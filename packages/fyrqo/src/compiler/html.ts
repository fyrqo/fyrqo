/** HTML facts the compiler needs: void elements, SVG tags, delegated events, entities. */

import type { JSXAttributeItem } from 'oxc-parser'
import { decodeEntities } from '#config/entities'
import { anyNode, jsxAttrName, literalValue } from './ast.ts'

export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
])

/** Elements whose content is raw text, where comments (hydration markers) would show as text. */
export const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
])

/**
 * Whether an element without children in the source can have content on the page: a text it reads as it is, or what
 * comes from its properties (`...`: a spread), from a script that gets it by `ref`, or from a custom element itself.
 */
export const canBeFilled = (tag: string, props: string[]): boolean =>
  RAW_TEXT_ELEMENTS.has(tag) ||
  tag.includes('-') ||
  props.some((p) => /^(?:\.{3}|ref|innerHTML|innerText|textContent)$/.test(p))

// The names of the browsers' standards, as TypeScript has them: it asks here for one that is new or that is missing.

type Svg = keyof SVGElementTagNameMap
type MathMl = keyof MathMLElementTagNameMap

/** The elements that are a part of what is around them: a link is one of HTML, of a drawing or of a formula. */
type Shared = keyof HTMLElementTagNameMap & (Svg | MathMl)
const SHARED: Record<Shared, 1> = { a: 1, script: 1, style: 1, title: 1 }

const SVG: Record<Exclude<Svg, 'svg' | Shared>, 1> = {
  animate: 1,
  animateMotion: 1,
  animateTransform: 1,
  circle: 1,
  clipPath: 1,
  defs: 1,
  desc: 1,
  ellipse: 1,
  feBlend: 1,
  feColorMatrix: 1,
  feComponentTransfer: 1,
  feComposite: 1,
  feConvolveMatrix: 1,
  feDiffuseLighting: 1,
  feDisplacementMap: 1,
  feDistantLight: 1,
  feDropShadow: 1,
  feFlood: 1,
  feFuncA: 1,
  feFuncB: 1,
  feFuncG: 1,
  feFuncR: 1,
  feGaussianBlur: 1,
  feImage: 1,
  feMerge: 1,
  feMergeNode: 1,
  feMorphology: 1,
  feOffset: 1,
  fePointLight: 1,
  feSpecularLighting: 1,
  feSpotLight: 1,
  feTile: 1,
  feTurbulence: 1,
  filter: 1,
  foreignObject: 1,
  g: 1,
  image: 1,
  line: 1,
  linearGradient: 1,
  marker: 1,
  mask: 1,
  metadata: 1,
  mpath: 1,
  path: 1,
  pattern: 1,
  polygon: 1,
  polyline: 1,
  radialGradient: 1,
  rect: 1,
  set: 1,
  stop: 1,
  switch: 1,
  symbol: 1,
  text: 1,
  textPath: 1,
  tspan: 1,
  use: 1,
  view: 1,
}

const MATHML: Record<Exclude<MathMl, 'math' | Shared>, 1> = {
  annotation: 1,
  'annotation-xml': 1,
  maction: 1,
  merror: 1,
  mfrac: 1,
  mi: 1,
  mmultiscripts: 1,
  mn: 1,
  mo: 1,
  mover: 1,
  mpadded: 1,
  mphantom: 1,
  mprescripts: 1,
  mroot: 1,
  mrow: 1,
  ms: 1,
  mspace: 1,
  msqrt: 1,
  mstyle: 1,
  msub: 1,
  msubsup: 1,
  msup: 1,
  mtable: 1,
  mtd: 1,
  mtext: 1,
  mtr: 1,
  munder: 1,
  munderover: 1,
  semantics: 1,
}

/** The elements of SVG that HTML does not have. */
export const SVG_ELEMENTS: ReadonlySet<string> = new Set(Object.keys(SVG))
/** The elements of MathML, all in a `<math>`. */
export const MATHML_ELEMENTS: ReadonlySet<string> = new Set(Object.keys(MATHML))

/** What an element is a part of: a drawing, a formula, or neither. The HTML parser makes it by what is around it. */
export type Foreign = 'svg' | 'math' | ''

/** What the content of an element `tag` is a part of, which itself is one of `around`. */
export const foreignIn = (tag: string, around: Foreign): Foreign => {
  if (tag === 'svg' || tag === 'math') return tag
  // These hold HTML again.
  return /^(?:foreignObject|desc|title|annotation-xml|m[inos]|mtext)$/.test(tag) ? '' : around
}

/**
 * What a template has to stand in to be read as what it is, with `tag` as its first element, which is written in
 * `around` and has `kids` in it. (An `<svg>` and a `<math>` say it themselves.)
 */
export const foreignOf = (tag: string, around: Foreign, kids: string[]): Foreign => {
  if (MATHML_ELEMENTS.has(tag)) return 'math'
  if (SVG_ELEMENTS.has(tag)) return 'svg'
  if (!Object.hasOwn(SHARED, tag)) return ''
  return around || (kids.map((kid) => foreignOf(kid, '', [])).find((of) => of) ?? '')
}

/** Attributes set as DOM properties rather than attributes. */
const DOM_PROPERTIES: ReadonlySet<string> = new Set([
  'value',
  'checked',
  'selected',
  'muted',
  'indeterminate',
  'innerHTML',
  'textContent',
  'innerText',
])

/** The props that say what is in an element. */
export const isContent = (name: string): boolean =>
  /^(?:innerHTML|textContent|innerText)$/.test(name)

/**
 * Whether a prop of an element is one of its properties. The `value` of these is what an attribute says: as a property
 * it refuses what is no number, or makes 0 of nothing.
 */
export const isProperty = (tag: string, name: string): boolean =>
  DOM_PROPERTIES.has(name) &&
  !(name === 'value' && /^(?:progress|meter|li|button|option|data|param)$/.test(tag))

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

/** Normalizes JSX text whitespace the same way Babel and TypeScript do. */
export function cleanJsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/)
  let lastNonEmpty = 0
  for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i] as string)) lastNonEmpty = i
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    let line = (lines[i] as string).replace(/\t/g, ' ')
    if (i !== 0) line = line.replace(/^ +/, '')
    if (i !== lines.length - 1) line = line.replace(/ +$/, '')
    if (line) {
      if (i !== lastNonEmpty) line += ' '
      out += line
    }
  }
  return out
}

/** What `innerHTML="<b>…</b>"` or `textContent={'…'}` puts into an element, when the author wrote it out. */
export function fixedContent(attr: JSXAttributeItem): string | undefined {
  if (attr.type !== 'JSXAttribute' || !isContent(jsxAttrName(attr))) return undefined
  const { value } = attr
  if (value?.type === 'Literal') return decodeEntities(String(value.value))
  if (value?.type !== 'JSXExpressionContainer') return undefined
  const text = literalValue(anyNode(value.expression))?.value
  return typeof text === 'string' ? text : undefined
}
