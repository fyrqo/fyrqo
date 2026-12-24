/** Rust-first endpoints use the same route contract, compiler and dispatch as +server.ts. */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { REQUEST } from '#compiler/rust-exports'
import { within, writeIfChanged } from '#config/fs'
import type { ResolvedConfig } from './config.ts'
import { type CrateInfo, findCrates, type RustExport, rustTarget } from './crates.ts'
import { endpointFolders, paramNames } from './rust-api-folder.ts'
import { resultOf } from './rust-results.ts'

type Source = 'params' | 'query' | 'body' | 'response'

function scalar(type: string): string | undefined {
  if (type === 'str' || type === 'String') return 's.string()'
  if (type === 'bool') return 's.boolean()'
  if (type === 'f64' || type === 'f32') return 's.number()'
  const integer = /^([iu])(8|16|32|64|size)$/.exec(type)
  if (!integer) return
  // Values must round-trip through JSON numbers on every host.
  const signed = integer[1] === 'i'
  const bits = integer[2] === 'size' ? 32 : Number(integer[2])
  const bound = 2 ** (bits - Number(signed))
  const min = signed ? Math.max(-bound, Number.MIN_SAFE_INTEGER) : 0
  return `s.integer().min(${min}).max(${Math.min(bound - 1, Number.MAX_SAFE_INTEGER)})`
}

function field(name: string, schema: string): string {
  if (['__proto__', 'constructor', 'prototype'].includes(name))
    throw new Error(`reserved field name ${name}`)
  return `${JSON.stringify(name)}: ${schema}`
}

function schema(crate: CrateInfo, rust: string, source: Source, stack: string[] = []): string {
  const type = rust
    .trim()
    .replace(/^&\s*(?:'\w+\s+)?/, '')
    .replace(/^(?:::)?(?:\w+::)+(?=\w)/, '')
  const primitive = scalar(type)
  if (primitive) return primitive
  const option = /^Option\s*<([\s\S]+)>$/.exec(type)?.[1]
  if (option && source !== 'params') {
    const inner = schema(crate, option, source, stack)
    return inner + (source === 'query' ? '.optional()' : '.nullable()')
  }
  if (source === 'params' || source === 'query')
    throw new Error(`${source} must use scalar arguments, got ${rust}`)
  if (type === '()' && source === 'response') return 's.null()'
  const list = /^Vec\s*<([\s\S]+)>$/.exec(type)?.[1]
  if (list) return `s.array(${schema(crate, list, source, stack)})`
  const structs = crate.structs.filter((s) => s.name === type)
  const struct = structs[0]
  const custom = struct?.custom ?? (source === 'body' ? struct?.customBody : undefined)
  if (!struct || custom || structs.length !== 1 || stack.includes(type))
    throw new Error(
      `unsupported ${source} type ${rust}${custom ? ` (${custom})` : ''}. Use a named JSON struct with plain serde fields or write +server.ts`,
    )
  // What serde reads and what it writes differ: a `default` can be missing from a body, and is in every answer.
  const fields = struct.fields.map(({ name, rust, missing, skipIf }) => {
    const optional = source === 'body' ? missing : skipIf
    return field(
      name,
      schema(crate, rust, source, [...stack, type]) + (optional ? '.optional()' : ''),
    )
  })
  return object(fields) + (struct.strict && source === 'body' ? '.strict()' : '')
}

const object = (fields: string[]) => `s.object({ ${fields.join(', ')} })`

/** One method's `route()`. `folder` is `path` as the route tree has it, with the names of its parameters. */
function handler(
  crate: CrateInfo,
  fn: RustExport,
  method: string,
  path: string,
  folder: string,
): string {
  const params: string[] = []
  const query: string[] = []
  const spec: string[] = []
  const own = paramNames(path)
  const names = paramNames(folder)
  const args = fn.params.map(({ name, rust }) => {
    if (!/^[a-zA-Z_]\w*$/.test(name) || name === '_') throw new Error('use named arguments')
    // The function's argument by its place in the path: the folder may call the parameter something else.
    const param = names[own.indexOf(name)]
    if (param !== undefined) {
      params.push(field(param, schema(crate, rust, 'params')))
      return `input.params${/^\d/.test(param) ? `[${JSON.stringify(param)}]` : `.${param}`}`
    }
    if (name === 'body') {
      if (!['POST', 'PUT', 'PATCH'].includes(method))
        throw new Error('body requires POST, PUT or PATCH')
      spec.push(`body: ${schema(crate, rust, 'body')}`)
      return 'input.body'
    }
    const type = schema(crate, rust, 'query')
    query.push(field(name, type))
    return `input.query.${name}${type.endsWith('.optional()') ? ' ?? null' : ''}`
  })
  if (params.length !== names.length) throw new Error(`missing path argument for ${path}`)
  if (params.length) spec.push(`params: ${object(params)}`)
  if (query.length) spec.push(`query: ${object(query)}`)
  const ret = (resultOf(fn.ret)?.[0] ?? fn.ret).trim()
  const status = fn.api?.status ?? 200
  if (status === 204 && ret !== '()')
    throw new Error(
      'an answer with the status 204 has no body: let the function give nothing, `()`',
    )
  const ctx = fn.request ? 'ctx' : '_ctx'
  const passed = fn.request ? [ctx, ...args] : args
  const taken = args.length ? `${ctx}, input` : fn.request ? ctx : ''
  const call = `await call${method}(${passed.join(', ')})`
  const init = status === 200 ? '' : `, { status: ${status} }`
  spec.push(
    status === 204
      ? `responses: { 204: { description: 'No Content' } as unknown as TypeOnly<undefined> }`
      : `responses: { ${status}: ${schema(crate, ret, 'response')} }`,
  )
  const answer =
    status === 204 ? `{ ${call}; return new Response(null${init}) }` : `json(${call}${init})`
  return `import { ${fn.name}${fn.request ? REQUEST : ''} as call${method} } from 'rust:${crate.ident}'
export const ${method} = route({ ${spec.join(', ')} }, async (${taken}) => ${answer})`
}

/** What a build says of an endpoint in a crate whose endpoints the app doesn't serve. */
const notServed = (root: string, crate: string, { name, file, api }: RustExport): string =>
  `${api?.method} ${api?.path} (\`${name}\` in ${relative(root, file)}) is not served: an endpoint belongs in the crate ${crate}, or in a member of its workspace below that folder. Write one there that calls this function`

/**
 * Generates one ordinary endpoint module per URL in the app's own backend crate or workspace, by the route folder
 * whose `+server.ts` it stands for. `warn` gets a message for each endpoint in another crate, and for each layout that
 * an endpoint's URL matches but that does not cover the endpoint, unless that stops the build.
 */
export function rustApiFiles(
  config: Pick<
    ResolvedConfig,
    'root' | 'backend' | 'workDir' | 'routesDir' | 'api' | 'adapter' | 'service'
  >,
  crates: readonly CrateInfo[] = findCrates(config.root, config.backend.crate, rustTarget(config)),
  warn?: (message: string) => void,
): Map<string, string> {
  const groups = new Map<string, Map<string, string>>()
  const owner = resolve(config.root, config.backend.crate)
  const { folderOf, warnings } = endpointFolders(config)
  for (const crate of crates) {
    const served = within(owner, crate.dir)
    // A crate that a service doesn't use can be another service's.
    const told = crate.backend || !config.service
    for (const fn of crate.exports) {
      if (!fn.api) continue
      if (!served) {
        if (told) warn?.(notServed(config.root, config.backend.crate, fn))
        continue
      }
      const { path, method } = fn.api
      try {
        if (
          !/^[a-zA-Z_]\w*$/.test(crate.ident) ||
          crate.exports.some((other) => other !== fn && other.name === fn.name)
        )
          throw new Error(`expected a unique export name in ${crate.ident}`)
        const folder = folderOf(method, path)
        const handlers = groups.get(folder) ?? new Map<string, string>()
        if (handlers.has(method)) throw new Error(`duplicate ${method} ${path}`)
        handlers.set(method, handler(crate, fn, method, path, folder))
        groups.set(folder, handlers)
      } catch (e) {
        throw new Error(
          `${fn.file}: #[fyrqo::api] ${fn.name}: ${e instanceof Error ? e.message : e}`,
        )
      }
    }
  }
  if (warn) for (const message of warnings()) warn(message)
  const modules = new Map<string, string>()
  const generated = join(config.workDir, 'rust-api')
  const old = new Set(existsSync(generated) ? readdirSync(generated) : [])
  for (const [folder, handlers] of groups) {
    const all = [...handlers.values()].join('\n')
    const types = all.includes('TypeOnly<') ? ', type TypeOnly' : ''
    const code = `import { route, s${types} } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
${all}
`
    const name = Bun.hash(`${config.backend.crate}:${folder}`).toString(36)
    const file = join(generated, name, '+server.ts')
    writeIfChanged(file, code)
    modules.set(folder, file)
    old.delete(name)
  }
  // Those of paths that the crate has no longer.
  for (const name of old) rmSync(join(generated, name), { recursive: true, force: true })
  return modules
}
