import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { asNodes } from '../../packages/fyrqo/src/compiler/ast.ts'
import { compile } from '../../packages/fyrqo/src/compiler/transform.ts'
import { renderToString } from '../../packages/fyrqo/src/server/runtime.ts'
import { Module, methodGuard, quote } from './lower.ts'

const ssrRuntime = resolve(import.meta.dir, '../../packages/fyrqo/src/server/runtime.ts')

// Only accept the shape emitted for the trial's synchronous, text-only component.
// Never evaluate an arbitrary expression from a template to produce native source.
export function emitPage(page: Module): string {
  const [imports, exp] = page.body
  if (
    imports?.type !== 'ImportDeclaration' ||
    page.literal(imports.source, imports) !== ssrRuntime ||
    !exp ||
    exp.type !== 'ExportDefaultDeclaration' ||
    page.body.length !== 2
  )
    return page.fail(exp, 'expected the SSR runtime import and a default page')
  const aliases = new Map<string, string>()
  for (const item of asNodes(imports.specifiers)) {
    const name = page.name(item.imported, item)
    if (name !== 'ssr' && name !== 'hole') page.fail(item, `unsupported SSR helper ${name}`)
    aliases.set(name, page.name(item.local, item))
  }
  const fn = page.node(exp.declaration, 'FunctionDeclaration', exp)
  const params = asNodes(fn.params)
  const body = page.statements(fn)
  const ret = body[0]
  if (params.length !== 1 || fn.async || body.length !== 1 || ret?.type !== 'ReturnStatement')
    return page.fail(fn, 'expected synchronous Page(props) with one return')
  const prop = `${page.name(params[0], fn)}.q`
  const ssr = page.node(ret.argument, 'CallExpression', ret)
  const [array, ...holes] = asNodes(ssr.arguments)
  if (page.name(ssr.callee, ssr) !== aliases.get('ssr') || array?.type !== 'ArrayExpression')
    return page.fail(ssr, 'expected ssr with static HTML fragments')
  const parts = asNodes(array.elements)
  if (!parts.length || parts.length !== holes.length + 1) page.fail(ssr, 'unbalanced SSR fragments')
  const output: string[] = []
  for (const [i, part] of parts.entries()) {
    output.push(quote(page.literal(part, array)))
    const hole = holes[i]
    if (!hole) continue
    const args = asNodes(hole.arguments)
    if (
      hole.type !== 'CallExpression' ||
      page.name(hole.callee, hole) !== aliases.get('hole') ||
      args.length !== 1
    )
      page.fail(hole, 'expected a dynamic HTML text child')
    const getter = page.node(args[0], 'ArrowFunctionExpression', hole)
    if (getter.async || asNodes(getter.params).length || page.path(getter.body, getter) !== prop)
      page.fail(getter, 'only the q text prop is supported')
    output.push('htmlText(q)')
  }
  return output.join(' + ')
}

export async function pageTrial(dir: string) {
  const tsx =
    'export default function Page(props: { q: string }) { return <main><h1>Search</h1><p>{props.q}</p></main> }'
  const filename = join(dir, 'Page.ts')
  const { code } = compile(tsx, 'Page.tsx', { mode: 'ssr', ssrRuntime })
  const body = emitPage(new Module(filename, code))
  writeFileSync(filename, code)
  const { default: Page } = await import(filename)
  return {
    lines: [
      'use http',
      'use webtext',
      'fn route(req: Request) -> Response uses net {',
      'if req.path != "/" { return Response { status: 404, contentType: "text/plain; charset=utf-8", body: "Not found" } }',
      ...methodGuard,
      'let q = queryValue(requestQuery(), "q", "")',
      'return Response { status: 200, contentType: "text/html; charset=utf-8", body: ' +
        body +
        ' }',
      '}',
    ],
    render: (q: string) =>
      renderToString(() => Page({ q }), {
        resolveIsland: () => undefined,
        islands: [],
        dev: false,
      }),
  }
}
