/** What a page puts into its HTML is written where it belongs, not made as a text of its own first. */
import { expect, test } from 'bun:test'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'

/** The Rust of a page that returns `jsx`. */
function page(jsx: string, before = ''): string {
  const source = `import { For, Show } from 'fyrqo'
 export default function Page({ data }) { ${before} return ${jsx} }`
  const scan = scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', source)
  const code = emitModule(scan, { resolve: () => undefined })
  return code.slice(code.indexOf('fn c_Page('))
}
/** How many texts it begins: the page's own, and one for each piece of HTML that is made first. */
const texts = (code: string): number => code.split('let mut __h = String::new()').length - 1

test('rows, conditions and lists are written into the page', () => {
  for (const child of [
    '<For each={data.rows}>{(row, i) => <li>{i}{row.name}</li>}</For>',
    '<For each={data.rows} fallback={<li>None</li>}>{(row) => <li>{row.name}</li>}</For>',
    '<Show when={data.open} fallback={<b>No</b>}><b>Yes</b></Show>',
    '{data.rows.map((row) => <li>{row.name}</li>)}',
    '{data.rows.map((row) => { const n = row.name; if (n) return <b>{n}</b>; return null })}',
    '{data.open ? <b>Yes</b> : <i>No</i>}',
    '{data.open && <b>Yes</b>}',
    '{data.name || <b>None</b>}',
    '{data.name ?? <b>None</b>}',
    '{[data.name, <b>1</b>]}',
    '{data.rows.map((row) => row.tags.map((tag) => <i>{tag}</i>))}',
  ])
    expect([child, texts(page(`<ul>${child}</ul>`))]).toEqual([child, 1])
})

test('a child has its marks around all that is written for it', () => {
  const code = page('<p>{data.open ? <b>Yes</b> : data.name}</p>')
  expect(code).toMatch(/r\.open\(&mut __h\); if .* r\.close\(&mut __h\);/)
  // Its parts have none of their own.
  expect(code).toContain('fyrqo::html::esc_into(&mut __h, ')
  expect(code).not.toContain('r.hole(')
})

test('a template is written in pieces, its own text escaped by the build', () => {
  const code = page('<p id={`r<$' + '{data.id}`}>{`a & $' + '{data.name}`}</p>')
  expect(code).toContain('r&lt;"); fyrqo::html::string_into(&mut __h, ')
  expect(code).toContain('__h.push_str("a &amp; ")')
  expect(code.match(/fyrqo::html::string_into\(&mut __h, /g)).toHaveLength(2)
  expect(code).not.toContain('fyrqo::js::template(')
})

test('what can not be written in place is made first', () => {
  // A `return` in a loop goes on in the loop's own way.
  const loop = page(
    '<ul>{data.rows.map((row) => { for (const x of row.xs) if (x) return <b>{x}</b>; return null })}</ul>',
  )
  expect(texts(loop)).toBeGreaterThan(1)
  // A value that a variable holds is one already.
  expect(texts(page('<p>{made}</p>', 'const made = <b>{data.name}</b>;'))).toBe(2)
  // There are no elements in a `<title>`.
  expect(page('<title>{data.open ? <b>Yes</b> : "No"}</title>')).toContain('text_into(&mut __h, ')
})

test('a row is read where the list has it, and copied for what may outlive the turn', () => {
  const lent = page('<ul>{data.rows.map((row) => <li>{row.name}</li>)}</ul>')
  expect(lent).toMatch(/let v_row: &fyrqo::Value = __item\d+;/)
  expect(lent).toMatch(/v_row\.lend\("name", &mut fyrqo::Value::Undefined\)\?/)
  const kept = page(
    '<ul>{data.rows.map((row) => { let x = row; x = 1; return <li>{x}</li> })}</ul>',
  )
  expect(kept).toMatch(/let mut v_x: fyrqo::Value = v_row\.clone\(\);/)
})
