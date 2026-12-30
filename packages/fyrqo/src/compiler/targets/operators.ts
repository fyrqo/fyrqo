/** The operators of the form (`form.ts`). */

/** The operators that give a number, or a text for `+`. */
export const BIT_OPERATORS = ['&', '|', '^', '<<', '>>', '>>>'] as const
export type BitOperator = (typeof BIT_OPERATORS)[number]
export const MATH_OPERATORS = ['+', '-', '*', '/', '%', '**', ...BIT_OPERATORS] as const
export type MathOperator = (typeof MATH_OPERATORS)[number]

/** The operators that give `true` or `false`. */
export const COMPARISONS = ['===', '!==', '==', '!=', '<', '>', '<=', '>='] as const
export type Comparison = (typeof COMPARISONS)[number]

/** The operators with one side. */
export const UNARY_OPERATORS = ['!', '-', '+', 'void', 'typeof'] as const
export type UnaryOperator = (typeof UNARY_OPERATORS)[number]

/** The operators of an assignment, without its `=`. `++` counts, also when the variable holds text. */
export const ASSIGNMENTS = [...MATH_OPERATORS, '??', '||', '&&'] as const
export type Assignment = (typeof ASSIGNMENTS)[number] | '++'

/** `operator` as one of `list`, or `undefined` when it is another one. */
export const operatorIn = <T extends string>(
  list: readonly T[],
  operator: unknown,
): T | undefined => list.find((known) => known === operator)
