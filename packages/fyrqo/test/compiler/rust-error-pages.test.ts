/** A compiled app has each layout and error page once: a guard its route asked is known to the error page around it. */
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

test('routes and error pages share the layouts of their folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const layout = 'export default function L(props) { return <main>{props.children}</main> }'
  const guard =
    "export async function guard(ctx) { return ctx.request.headers.get('x-user') !== null }"
  const page = 'export default function P() { return <p>Page</p> }'
  const files: Record<string, string> = {
    'src/routes/+layout.tsx': layout,
    'src/routes/+error.tsx': page,
    'src/routes/+page.tsx': page,
    'src/routes/admin/+layout.tsx': `${guard}\n${layout}`,
    'src/routes/admin/+error.tsx': page,
    'src/routes/admin/+page.tsx': page,
    'src/routes/admin/users/+page.tsx': page,
    // An endpoint alone: only the guard and the hooks of its layouts count.
    'src/routes/api/+layout.tsx': `${guard}\n${layout}`,
    'src/routes/api/+server.ts':
      "import { json } from 'fyrqo/server'\nexport async function GET() { return json({ ok: true }) }",
  }
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), source)
  }
  const { code } = await compileRustApp({ root, srcDir: join(root, 'src') })
  const made = (type: string) =>
    code.split('\n').filter((l) => l.includes(`std::sync::Arc::new(fyrqo::${type} {`))
  const list = (name: string, text = '') =>
    [...text.matchAll(new RegExp(`${name}\\[(\\d+)\\]\\.clone\\(\\)`, 'g'))].map((m) =>
      Number(m[1]),
    )
  const lineOf = (start: string) => code.split('\n').find((l) => l.includes(start))

  expect(made('LayoutModule')).toHaveLength(3)
  expect(made('Boundary')).toHaveLength(2)
  for (const [pattern, depth] of [
    ['/', 1],
    ['/admin', 2],
    ['/admin/users', 2],
  ] as const) {
    const route = lineOf(`fyrqo::Route::new("${pattern}")`)
    const around = list('layouts', route)
    expect(around).toHaveLength(depth)
    // The nearest error page, in the very layouts of the route.
    const [error = -1] = list('boundaries', route)
    expect(list('layouts', made('Boundary')[error])).toEqual(around)
    if (pattern !== '/admin/users')
      expect(list('boundaries', lineOf(`pattern: "${pattern}".to_string()`))).toEqual([error])
  }
})
