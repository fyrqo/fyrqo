/**
 * Type entry for `jsxImportSource`. JSX is compiled by `@fyrqo/compiler`; reaching these
 * functions means a file skipped the compiler, which is a build configuration error.
 */
export type { JSX } from './jsx.ts'

function notCompiled(): never {
  throw new Error(
    '[fyrqo] JSX was not compiled. Make sure the fyrqo build plugin handles this file.',
  )
}

export const jsx: (...args: unknown[]) => never = notCompiled
export const jsxs: (...args: unknown[]) => never = notCompiled
export const jsxDEV: (...args: unknown[]) => never = notCompiled
export const Fragment: (...args: unknown[]) => never = notCompiled
