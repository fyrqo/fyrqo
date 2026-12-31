/** HTML facts the compiler needs: void elements, SVG tags, delegated events, entities. */

import type { JSXAttributeItem } from 'oxc-parser'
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

// JSX uses XHTML's named characters (HTML 4 plus apos). Numeric references are handled below.
const NAMED_ENTITIES = new Map<string, string>()
for (const pair of [
  'quot:34 amp:38 apos:39 lt:60 gt:62 nbsp:160 iexcl:161 cent:162 pound:163 curren:164 yen:165 brvbar:166 sect:167 uml:168 copy:169 ordf:170 laquo:171 not:172 shy:173 reg:174 macr:175 deg:176 plusmn:177 sup2:178 sup3:179 acute:180 micro:181 para:182 middot:183 cedil:184 sup1:185 ordm:186 raquo:187 frac14:188 frac12:189 frac34:190 iquest:191 Agrave:192 Aacute:193 Acirc:194 Atilde:195 Auml:196 Aring:197 AElig:198 Ccedil:199 Egrave:200 Eacute:201 Ecirc:202 Euml:203 Igrave:204 Iacute:205 Icirc:206 Iuml:207 ETH:208 Ntilde:209 Ograve:210 Oacute:211 Ocirc:212 Otilde:213 Ouml:214 times:215 Oslash:216 Ugrave:217 Uacute:218 Ucirc:219 Uuml:220 Yacute:221 THORN:222 szlig:223 agrave:224 aacute:225 acirc:226 atilde:227 auml:228 aring:229 aelig:230 ccedil:231 egrave:232 eacute:233 ecirc:234 euml:235 igrave:236 iacute:237 icirc:238 iuml:239 eth:240 ntilde:241 ograve:242 oacute:243 ocirc:244 otilde:245 ouml:246 divide:247 oslash:248 ugrave:249 uacute:250 ucirc:251 uuml:252 yacute:253 thorn:254 yuml:255 OElig:338 oelig:339 Scaron:352 scaron:353 Yuml:376 fnof:402 circ:710 tilde:732 Alpha:913 Beta:914 Gamma:915 Delta:916 Epsilon:917 Zeta:918 Eta:919 Theta:920 Iota:921 Kappa:922 Lambda:923 Mu:924 Nu:925 Xi:926 Omicron:927 Pi:928 Rho:929 Sigma:931 Tau:932 Upsilon:933 Phi:934 Chi:935 Psi:936 Omega:937 alpha:945 beta:946 gamma:947 delta:948 epsilon:949 zeta:950 eta:951 theta:952 iota:953 kappa:954 lambda:955 mu:956 nu:957 xi:958 omicron:959 pi:960 rho:961 sigmaf:962 sigma:963 tau:964 upsilon:965 phi:966 chi:967 psi:968 omega:969 thetasym:977 upsih:978 piv:982',
  'ensp:8194 emsp:8195 thinsp:8201 zwnj:8204 zwj:8205 lrm:8206 rlm:8207 ndash:8211 mdash:8212 lsquo:8216 rsquo:8217 sbquo:8218 ldquo:8220 rdquo:8221 bdquo:8222 dagger:8224 Dagger:8225 bull:8226 hellip:8230 permil:8240 prime:8242 Prime:8243 lsaquo:8249 rsaquo:8250 oline:8254 frasl:8260 euro:8364 image:8465 weierp:8472 real:8476 trade:8482 alefsym:8501 larr:8592 uarr:8593 rarr:8594 darr:8595 harr:8596 crarr:8629 lArr:8656 uArr:8657 rArr:8658 dArr:8659 hArr:8660 forall:8704 part:8706 exist:8707 empty:8709 nabla:8711 isin:8712 notin:8713 ni:8715 prod:8719 sum:8721 minus:8722 lowast:8727 radic:8730 prop:8733 infin:8734 ang:8736 and:8743 or:8744 cap:8745 cup:8746 int:8747 there4:8756 sim:8764 cong:8773 asymp:8776 ne:8800 equiv:8801 le:8804 ge:8805 sub:8834 sup:8835 nsub:8836 sube:8838 supe:8839 oplus:8853 otimes:8855 perp:8869 sdot:8901 lceil:8968 rceil:8969 lfloor:8970 rfloor:8971',
  'lang:9001 rang:9002 loz:9674 spades:9824 clubs:9827 hearts:9829 diams:9830',
]
  .join(' ')
  .split(' ')) {
  const at = pair.indexOf(':')
  NAMED_ENTITIES.set(pair.slice(0, at), String.fromCodePoint(Number(pair.slice(at + 1))))
}

/** Decodes HTML entities as JSX does for text and attribute strings. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number(body.slice(1))
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '�'
    }
    return NAMED_ENTITIES.get(body) ?? match
  })
}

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
