/** `fyrqo/i18n` in portable code: messages, plurals and what depends on the page's locale. */

import { unwrapTs } from '../ast.ts'
import { held, type Step, type Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { FnState, Node, Scope } from './emit.ts'
import { isFn } from './nodes.ts'
import { rust, rustStr, taking } from './print.ts'
import { CONTEXT } from './rules/context.ts'

/** What this module needs of the emitter. */
const LIVE = new Set(['livePages', 'mozilla', 'libreTranslate'])
/** Why a function of `fyrqo/i18n` has no form in Rust. */
export const notInRust = (name: string) =>
  LIVE.has(name) ? CONTEXT.liveTranslation(name) : CONTEXT.browserOnly(name)

export interface LocaleEmitter {
  readonly fn: Pick<FnState, 'render'>
  uid(prefix: string): string
  fail(node: Node, refusal: Refusal): never
  expr(node: Node, scope: Scope): string
  bind(p: Node | undefined, value: Value, scope: Scope): Step[]
  fnBodyValue(fn: Node, scope: Scope): Value
}

/** What renders (`r`), which knows the page's locale. */
function renderer(em: LocaleEmitter, e: Node, name: string): string {
  if (!em.fn.render) em.fail(e, CONTEXT.page(name))
  return '&r'
}

/** The page's locale for `fyrqo/i18n` (`r.i18n()`): only while rendering. */
export function pageLocale(em: LocaleEmitter, e: Node, name: string): string {
  if (!em.fn.render) em.fail(e, CONTEXT.page(name))
  return 'r.i18n()'
}

/** Compiled `fyrqo/i18n` calls (`m`, `t` and `l` come from the compiler's message extraction). */
export function i18nCall(em: LocaleEmitter, f: string, e: Node, scope: Scope): string {
  const args = e.arguments as Node[]
  const lit = (n: Node | undefined, type: 'number' | 'string'): string | undefined => {
    const v = n ? unwrapTs(n) : undefined
    if (!v || (v.type === 'Identifier' && v.name === 'undefined')) return undefined
    if (v.type !== 'Literal' || typeof v.value !== type)
      return em.fail(v, CONTEXT.literalAdded(f, type))
    return type === 'number' ? `${v.value}u32` : rustStr(v.value)
  }
  const value = (n: Node | undefined): string => (n ? em.expr(n, scope) : 'fyrqo::Value::Undefined')
  switch (f) {
    case 'm':
      return messageCall(em, e, scope)
    case 't':
      return `fyrqo::i18n::t(${pageLocale(em, e, f)}, ${lit(args[0], 'number')}, ${lit(args[1], 'string')}, &${value(args[2])})`
    case 'resolveMessage':
      return `fyrqo::i18n::resolve_message(${args[1] ? 'None' : `Some(${renderer(em, e, f)})`}, &${value(args[0])}, &${value(args[1])})`
    case 'plural': {
      const id = lit(args[2], 'number')
      const lang = lit(args[3], 'string')
      return `fyrqo::i18n::plural(${pageLocale(em, e, f)}, &${value(args[0])}, &${value(args[1])}, ${id ? `Some(${id})` : 'None'}, ${lang ? `Some(${lang})` : 'None'}, &${value(args[4])})`
    }
    case 'select':
      return `fyrqo::i18n::select(&${value(args[0])}, &${value(args[1])})`
    case 'l':
      return `fyrqo::i18n::l(${pageLocale(em, e, f)}, &${value(args[0])}, &${value(args[1])})`
    case 'formatLocale':
      return `fyrqo::i18n::format_locale(${renderer(em, e, f)}, &${value(args[0])})`
    case 'localesFor':
      return `fyrqo::i18n::locales_for(${pageLocale(em, e, f)}, &${value(args[0])})`
    case 'localeRoute':
      return `fyrqo::i18n::locale_route(${pageLocale(em, e, f)}, &${value(args[0])})`
    case 'locale':
      return `fyrqo::i18n::locale(${renderer(em, e, f)})`
    case 'message':
      // A literal is compiled away where messages are extracted: this file is none of those.
      if (!args[0] || unwrapTs(args[0]).type === 'Literal') return em.fail(e, CONTEXT.messageFile())
      return `fyrqo::i18n::deferred(&${value(args[0])}, &${value(args[1])})`
    default:
      return em.fail(e, notInRust(f))
  }
}

/**
 * `m(id, src, slots, tags)`: the message's tokens in the page's locale, walked here so each tag
 * renders inline (a tag may hold components, which are awaited).
 */
export function messageCall(em: LocaleEmitter, e: Node, scope: Scope): string {
  const [idNode, srcNode, slotsNode, tagsNode] = e.arguments as (Node | undefined)[]
  const id = idNode && unwrapTs(idNode)
  const src = srcNode && unwrapTs(srcNode)
  if (id?.type !== 'Literal' || typeof id.value !== 'number' || src?.type !== 'Literal')
    return em.fail(e, CONTEXT.messageSource())
  const page = pageLocale(em, e, 'm')
  const slots = slotsNode ? em.expr(slotsNode, scope) : 'fyrqo::Value::Undefined'
  const tags = tagsNode ? unwrapTs(tagsNode) : undefined
  if (
    tags &&
    tags.type !== 'ArrayExpression' &&
    !(tags.type === 'Identifier' && tags.name === 'undefined')
  )
    em.fail(tags, CONTEXT.messageTags())
  const [sl, p, i, c] = [em.uid('__sl'), em.uid('__p'), em.uid('__i'), em.uid('__c')]
  let arms = ''
  for (const [k, el] of ((tags?.elements ?? []) as Node[]).entries()) {
    const f = unwrapTs(el)
    if (!isFn(f)) em.fail(el, CONTEXT.messageTag())
    const inner = scope.child()
    const bind = taking(em.bind(f.params[0], held(c), inner))
    arms += `${k} => { ${bind} ${rust(em.fnBodyValue(f, inner))} } `
  }
  const T = 'fyrqo::i18n::Token'
  return `{ let ${sl} = ${slots}; let mut ${p} = fyrqo::i18n::Parts::default(); for __tk in fyrqo::i18n::message(${page}, ${id.value}u32, ${rustStr(src.value)}) { match __tk { ${T}::Text(s) => ${p}.text(&s), ${T}::Slot(s) => ${p}.push(${sl}.get(&s)), ${T}::Open => ${p}.open(), ${T}::Tag(${i}, close) => { #[allow(unused_variables)] let ${c} = if close { ${p}.close() } else { fyrqo::Value::Undefined }; #[allow(clippy::match_single_binding)] let v = match ${i} { ${arms}_ => fyrqo::Value::Undefined }; ${p}.push(v); } } } ${p}.finish() }`
}
