/** Every rule of the Rust target by its name: what the guide's table is made from, and what the tests go through. */
import type { Rule, Say } from '../../targets/rule.ts'
import { LANGUAGE, lackingRules } from '../../targets/rules/language.ts'
import { methodRuleList, VALUES } from '../../targets/rules/values.ts'
import { COLLECTIONS } from './collections.ts'
import { COMPILED } from './compiled.ts'
import { COMPONENTS, CONTEXT } from './context.ts'
import { FETCH } from './fetch.ts'
import { MODULES } from './modules.ts'
import { PATTERNS } from './patterns.ts'
import { QUERIES } from './queries.ts'
import { STORES } from './stores.ts'

/** The rules of one area, in the order the guide has them. */
export interface RuleArea {
  readonly title: string
  readonly rules: readonly Rule[]
}

const rulesIn = (area: Readonly<Record<string, Pick<Say<never>, 'rule'>>>): Rule[] =>
  Object.values(area).map(({ rule }) => rule)

export const RUST_RULES: readonly RuleArea[] = [
  { title: 'Language', rules: [...COMPILED.language, ...rulesIn(LANGUAGE), ...lackingRules()] },
  {
    title: 'Values and methods',
    rules: [
      ...COMPILED.values,
      ...rulesIn(PATTERNS),
      ...rulesIn(COLLECTIONS),
      ...rulesIn(QUERIES),
      ...rulesIn(VALUES),
      ...methodRuleList(),
    ],
  },
  { title: 'Files, hooks and route options', rules: [...COMPILED.files, ...rulesIn(MODULES)] },
  {
    title: 'Requests, stores of the server and answers',
    rules: [...COMPILED.requests, ...rulesIn(CONTEXT)],
  },
  { title: 'Calls with `fetch`', rules: [...COMPILED.fetch, ...rulesIn(FETCH)] },
  { title: 'Components', rules: [...COMPILED.components, ...rulesIn(COMPONENTS)] },
  { title: 'App stores', rules: [...COMPILED.stores, ...rulesIn(STORES)] },
]
