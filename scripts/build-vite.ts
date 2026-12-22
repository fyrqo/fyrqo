import { join } from 'node:path'

/** A Vite config runs in Node before it can transform TypeScript under node_modules. */
export async function buildVite(dir: string) {
  const result = await Bun.build({
    entrypoints: [join(dir, 'src/cli/vite.ts')],
    target: 'node',
    format: 'esm',
    external: ['oxc-parser'],
    minify: true,
    naming: 'vite.mjs',
    outdir: join(dir, 'dist/cli'),
  })
  if (!result.success) throw new AggregateError(result.logs, 'Vite plugin build failed')
}
