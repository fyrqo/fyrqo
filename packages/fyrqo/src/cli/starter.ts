import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Release packages include the same offline starter as create-fyrqo. */
export function starterDir() {
  const pkg = join(import.meta.dir, '../..')
  const source = join(pkg, '../create-fyrqo')
  return existsSync(join(pkg, '../../scripts/build-types.ts')) &&
    existsSync(join(source, 'src/init.ts'))
    ? source
    : join(pkg, 'dist/starter')
}

/** Resolve the package copy at runtime. No starter import enters the public declarations. */
export async function starterParts(): Promise<typeof import('../../../create-fyrqo/src/parts.ts')> {
  return import(join(starterDir(), 'src/parts.ts'))
}
