import { expect, test } from 'bun:test'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'

/** The Rust of a loader. */
const loader = (code: string): string => {
  const source = `import { defer } from 'fyrqo/server'
async function size(text) { return text.length }
export async function loader(ctx) { const rows = [1, 2]; ${code} }
export default function P() { return <p>x</p> }`
  const scan = scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', source)
  return emitModule(scan, { resolve: () => undefined })
}

test('text that a loop adds to grows in place', () => {
  const code = loader(`let csv = 'id\\n'
for (const r of rows) { csv += r + ';'; if (csv.length > 10) csv += '!' }
csv += 'end'
return { csv, size: csv.length }`)
  expect(code).toContain('let mut v_csv = fyrqo::js::Text::new(&fyrqo::Value::str("id\\n"));')
  expect(code.match(/v_csv\.push\(&/g)).toHaveLength(3)
  expect(code).toContain('v_csv.value().length()')
  expect(code).toContain('v_csv.value().clone()')
  for (const more of [
    'for (const a of rows) for (const b of rows) out += a + `-` + b',
    "for (const r of rows) out += rows.map((x) => x + r).join('') + out.slice(0, 1)",
    'try { for (const r of rows) out += await ctx.request.text() } catch { out += "?" }',
  ])
    expect([more, loader(`let out = \`\`; ${more}; return out`)]).toEqual([
      more,
      expect.stringContaining('v_out.push(&'),
    ])
})

test('work that runs apart gets a copy of the text, and the code goes on with its own', () => {
  const code = loader(`let out = ''
for (const r of rows) out += r
ctx.defer(size(out))
return { later: defer(size(out)), out }`)
  expect(code.match(/let v_out = v_out\.clone\(\);/g)).toHaveLength(2)
})

test('any other variable is a value as before', () => {
  for (const code of [
    // No loop, or no text.
    "let out = 'a'; out += 'b'",
    'let out = 0; for (const r of rows) out += r',
    'let out = rows[0]; for (const r of rows) out += r',
    // It gets another value, or code uses it that keeps what it uses.
    "let out = ''; for (const r of rows) out += r; out = 'x'",
    "let out = ''; for (const r of rows) { out += r; out ||= 'x' }",
    "let out = ''; for (const r of rows) out += r; ctx.defer(async () => { await ctx.kv.set('a', out) })",
    "let out = 'ab'; for (const c of out) out += c",
    // Another variable of its name.
    "let out = ''; for (const r of rows) { let out = r; out += 1 }",
  ])
    expect([code, loader(`${code}; return rows`)]).toEqual([
      code,
      expect.not.stringContaining('js::Text'),
    ])
})
