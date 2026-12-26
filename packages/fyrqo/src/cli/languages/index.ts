/** The languages whose functions an app can call. Another one is another entry here. */
import { duoryn } from './duoryn.ts'
import type { Language } from './matrix.ts'
import { rust } from './rust.ts'

export const LANGUAGES: readonly Language[] = [rust, duoryn]
