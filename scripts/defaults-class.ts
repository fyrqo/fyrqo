/** What may be said of a default, as `defaults-classes.ts` explains it. */
export type DefaultClass =
  | { kind: 'option'; where: string }
  | { kind: 'fixed'; why: string }
  | { kind: 'planned'; as: string }

export const option = (where: string): DefaultClass => ({ kind: 'option', where })
export const fixed = (why: string): DefaultClass => ({ kind: 'fixed', why })
