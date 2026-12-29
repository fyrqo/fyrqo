import { refused } from '../../targets/rule.ts'

/** For a target with types. */
export const OPEN_FORMAT = refused(
  '`Intl` whose language or options only the running app knows',
  'export const f = (language: string) => new Intl.NumberFormat(language).format(1)',
  () =>
    "Write the language and the options of an `Intl` format in its place, and call `format()` or `of()` of it: `new Intl.NumberFormat('en', { style: 'percent' })`. A date needs `timeZone: 'UTC'`, as each server may be in another zone. Plural forms in short numbers and most other calendars have no form.",
)
