/** Variables that get their value later. */
import { TEXT, type Type } from '../targets/types.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'

/** What a variable without a value holds until it gets one. TypeScript sees to it that nothing reads it before. */
export function unset(p: Printer, type: Type): string {
  switch (type.is) {
    case 'text':
      return '""'
    case 'mixed':
      return p.fit({ code: '""', type: TEXT }, { is: 'mixed', kinds: ['text', ...type.kinds] })
    case 'number':
    case 'date':
      return '0.0'
    case 'big':
      return 'decimal(0)'
    case 'flag':
      return 'false'
    case 'list':
      return p.empty(type.of)
    case 'markup':
    case 'maybe':
      return p.none(type)
    default:
      return p.refuse(DUORYN.unfinished())
  }
}
