/** Every rule of the Rust target by its name: what the guide's table is made from, and what the tests go through. */
import type { Rule, Say } from '../../targets/rule.ts'
import { COMPONENTS, CONTEXT } from './context.ts'
import { FETCH } from './fetch.ts'
import { LANGUAGE, lackingRules } from './language.ts'
import { MODULES } from './modules.ts'
import { STORES } from './stores.ts'
import { methodRuleList, VALUES } from './values.ts'

/** The rules of one area, in the order the guide has them. */
export interface RuleArea {
  readonly title: string
  readonly rules: readonly Rule[]
}

const rulesIn = (area: Readonly<Record<string, Pick<Say<never>, 'rule'>>>): Rule[] =>
  Object.values(area).map(({ rule }) => rule)

export const RUST_RULES: readonly RuleArea[] = [
  { title: 'Language', rules: [...rulesIn(LANGUAGE), ...lackingRules()] },
  { title: 'Values and methods', rules: [...rulesIn(VALUES), ...methodRuleList()] },
  { title: 'Files, hooks and route options', rules: rulesIn(MODULES) },
  { title: 'Requests, stores of the server and answers', rules: rulesIn(CONTEXT) },
  { title: 'Calls with `fetch`', rules: rulesIn(FETCH) },
  { title: 'Components', rules: rulesIn(COMPONENTS) },
  { title: 'App stores', rules: rulesIn(STORES) },
]
