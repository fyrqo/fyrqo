/** The functions of `fyrqo/i18n` for a target with types, which knows the language of a request as a number. */

import { unwrapTs } from '../ast.ts'
import { type Field, held, type Spoken, type Value } from '../targets/form.ts'
import { inEndpoint, refused } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { type LocaleEmitter, notInRust } from './i18n.ts'
import { isFn } from './nodes.ts'
import { CONTEXT } from './rules/context.ts'

/** What this module needs of the emitter. */
interface SpeechEmitter extends LocaleEmitter {
  value(node: Node, scope: Scope): Value
}

const NOTHING_MORE = {
  id: undefined,
  source: '',
  forms: new Map<string, string>(),
  lang: undefined,
  slots: [],
  tags: [],
  of: [],
}

export const OTHER_CATALOG = refused(
  '`resolveMessage()` with a catalog',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nimport { message, resolveMessage } from 'fyrqo/i18n'\nexport const GET = () => json(resolveMessage(message('Hello'), { locale: 'de', messages: {} }))",
  ),
  () => 'The server has the texts of the build. A catalog of its own has no form yet.',
)

export const OPEN_FORMS = refused(
  'forms of a plural or a choice that are not written out',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nimport { plural } from 'fyrqo/i18n'\nconst forms = { one: '# item', other: '# items' }\nexport const GET = () => json(plural(2, forms))",
  ),
  (name: string) => `Write the forms where they are used: \`${name}(…, { other: '…' })\`.`,
)

/** What the language of the request gives, without a message. */
export const spoken = (way: Spoken['way'], at: number, of: readonly Value[] = []): Spoken => ({
  op: 'spoken',
  way,
  ...NOTHING_MORE,
  of,
  at,
})

/** The node of an argument that is there, and is not `undefined`. */
function given(node: Node | undefined): Node | undefined {
  const of: Node | undefined = node && unwrapTs(node)
  return of?.type === 'Identifier' && of.name === 'undefined' ? undefined : of
}

/** The call of `name` of `fyrqo/i18n`. The compiler has written `m`, `t` and `l`, and the numbers of messages. */
export function spokenCall(em: SpeechEmitter, name: string, e: Node, scope: Scope): Value {
  const at = e.start
  const args: Node[] = e.arguments
  const [first, second, third, fourth, fifth] = args.map(given)
  /** With what the code says of it: `resolveMessage(views[at]!)`. */
  const value = (node: Node | undefined): Value =>
    node ? em.value(args.find((arg) => unwrapTs(arg) === node) ?? node, scope) : { op: 'undefined' }

  const literal = (node: Node | undefined): string | undefined => {
    if (!node) return undefined
    return node.type === 'Literal' && typeof node.value === 'string'
      ? node.value
      : em.fail(node, CONTEXT.literalAdded(name, 'string'))
  }
  const id = (node: Node | undefined): number | undefined => {
    if (!node) return undefined
    return node.type === 'Literal' && typeof node.value === 'number'
      ? node.value
      : em.fail(node, CONTEXT.literalAdded(name, 'number'))
  }
  /** The fields of an object that is written out. */
  const fields = (node: Node | undefined): { name: string; node: Node }[] => {
    if (!node) return []
    const properties: Node[] = node.type === 'ObjectExpression' ? node.properties : [node]
    return properties.map((prop) => {
      const key: unknown = prop.computed ? undefined : (prop.key?.name ?? prop.key?.value)
      return prop.type === 'Property' && key !== undefined
        ? { name: String(key), node: prop.value }
        : em.fail(prop, OPEN_FORMS(name))
    })
  }
  const slots = (node: Node | undefined): Field[] =>
    fields(node).map((field) => ({ name: field.name, value: value(field.node) }))

  switch (name) {
    case 'm':
      return {
        ...spoken('html', at),
        id: id(first),
        source: literal(second) ?? '',
        slots: slots(third),
        tags: tagsOf(em, fourth, scope),
      }
    case 't':
      return {
        ...spoken('text', at),
        id: id(first),
        source: literal(second) ?? '',
        slots: slots(third),
      }
    case 'plural': {
      const forms = fields(second).map(
        (form) => [form.name, literal(given(form.node)) ?? ''] as const,
      )
      return {
        ...spoken('plural', at, [value(first)]),
        id: id(third),
        forms: new Map(forms),
        lang: literal(fourth),
        slots: slots(fifth),
      }
    }
    case 'select':
      return selected(em, value(first), slots(second), at)
    case 'resolveMessage':
      if (second) return em.fail(second, OTHER_CATALOG())
      return spoken('resolved', at, [value(first)])
    case 'message': {
      const source = spoken('escaped', at, [value(first)])
      const key: Value = second
        ? { op: 'template', texts: ['', '\u0004', ''], values: [value(second), source] }
        : source
      const parts = [
        {
          fields: [
            { name: 'source', value: source },
            { name: 'key', value: key },
          ],
        },
      ]
      return { op: 'record', parts, at }
    }
    case 'l':
      return spoken('link', at, second ? [value(first), value(second)] : [value(first)])
    case 'locale':
      return spoken('code', at)
    case 'formatLocale':
      return spoken('format', at, first ? [value(first)] : [])
    case 'head':
      return spoken('headed', at, [value(first)])
    case 'localesFor':
      return spoken('published', at, [value(first)])
    case 'localeRoute': {
      const part = (way: 'routeId' | 'routePath'): Value => spoken(way, at, [value(first)])
      const all = [
        { name: 'id', value: part('routeId') },
        { name: 'path', value: part('routePath') },
      ]
      return { op: 'record', parts: [{ fields: all }], at }
    }
    default:
      return em.fail(e, notInRust(name))
  }
}

/** `[(children) => <strong>{children}</strong>]` */
function tagsOf(em: SpeechEmitter, node: Node | undefined, scope: Scope): Spoken['tags'] {
  if (!node) return []
  if (node.type !== 'ArrayExpression') return em.fail(node, CONTEXT.messageTags())
  const elements: Node[] = node.elements
  return elements.map((element) => {
    const fn: Node = unwrapTs(element)
    if (!isFn(fn)) return em.fail(element, CONTEXT.messageTag())
    const inner = scope.child()
    const name = em.uid('__c')
    const takes = em.bind(fn.params[0], held(name), inner)
    return { name, takes, gives: em.fnBodyValue(fn, inner) }
  })
}

/** `select(value, { female: …, other: … })` */
function selected(em: SpeechEmitter, of: Value, forms: readonly Field[], at: number): Value {
  const [name, label] = [em.uid('__of'), em.uid('b')]
  const other = forms.find((form) => form.name === 'other')?.value ?? { op: 'undefined' }
  const gives = forms.reduceRight<Value>((rest, form) => {
    if (form.name === 'other') return rest
    const right: Value = { op: 'text', value: String(form.name) }
    const test: Value = { op: 'compare', operator: '===', left: held(name), right, at }
    const { value: then } = form
    return { op: 'choice', test, then, otherwise: rest }
  }, other)
  const key: Value = { op: 'builtin', name: 'String', args: [of], known: undefined, at }
  const steps = [
    { op: 'keep', name, value: key },
    { op: 'return', value: gives, ending: { from: 'body', label } },
  ] as const
  return { op: 'body', label, steps }
}
