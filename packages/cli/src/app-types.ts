import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * `.fyrqo/types/assets.d.ts`: what a source file may import besides code. CSS is imported for its
 * side effect (`import './app.css'`); TypeScript 6 checks such imports, so it needs a declaration.
 */
export const ASSETS_DTS = `// Written by fyrqo build/dev/sync. Do not edit.
declare module '*.css' {}
`

/** Writes the app's generated declarations that do not depend on Rust or OpenAPI. */
export function writeAppTypes(root: string): void {
  const dir = join(root, '.fyrqo', 'types')
  const file = join(dir, 'assets.d.ts')
  if (existsSync(file) && readFileSync(file, 'utf8') === ASSETS_DTS) return
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, ASSETS_DTS)
}
