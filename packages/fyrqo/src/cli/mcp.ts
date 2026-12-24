import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, entries } from '#config'
import { isRecord } from '#config/guards'
import { projectCheck, projectRoutes } from './check.ts'
import { generateRoute, generatorKinds, projectTarget } from './project.ts'
import { configSpec } from './schema.ts'

class ToolError extends Error {}

const pkg = join(import.meta.dir, '../..')
const docs = existsSync(join(pkg, '../../docs/guide/ai.md'))
  ? join(pkg, '../../docs/guide')
  : join(pkg, 'dist/docs')
const pages = () =>
  readdirSync(docs)
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
    .sort()
function read(page: string) {
  if (!pages().includes(page)) throw new ToolError('Unknown guide page')
  return readFileSync(join(docs, `${page}.md`), 'utf8')
}
function sections(page: string) {
  return read(page)
    .split(/\n(?=##? )/)
    .map((text) => ({ page, heading: text.split('\n')[0]?.replace(/^#+ /, '') ?? '', text }))
}
function search(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return pages()
    .flatMap(sections)
    .map(({ page, heading, text }) => {
      const score = words.reduce(
        (n, w) =>
          n +
          Number(text.toLowerCase().includes(w)) +
          3 * Number(heading.toLowerCase().includes(w)),
        0,
      )
      return { page, heading, score, excerpt: text.slice(0, 240) }
    })
    .filter((item) => item.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
}

const field = { type: 'string', minLength: 1 }
const service = {
  ...field,
  description: 'Required for projects with services. Use routes to find names.',
}
const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: name !== 'create_route', destructiveHint: false },
})
const tools = [
  tool('docs_search', 'Search this installed version of the guide', { query: field }, ['query']),
  tool('docs_read', 'Read a guide page or heading', { page: field, heading: field }, ['page']),
  tool('config', 'List configuration options and defaults, optionally by key', { key: field }),
  tool('routes', 'Find routes, pages, endpoints and layouts', { path: field }),
  tool('check', 'Check project conventions and list islands', {
    files: {
      type: 'array',
      items: field,
      description:
        'Only these source files, by their path from the project root: src/components/Card.tsx. Every file without it.',
    },
  }),
  tool('size', 'Read the last production build sizes in bytes', { route: field, service }),
  tool(
    'create_route',
    'Generate a route, contract, island, store or channel. Use methods such as GET,PATCH on endpoints. Never overwrites.',
    {
      id: field,
      service,
      kind: { enum: generatorKinds },
      methods: field,
      dryRun: { type: 'boolean' },
    },
    ['id', 'kind'],
  ),
]

async function call(root: string, version: string, name: unknown, args: unknown): Promise<unknown> {
  const spec = tools.find((t) => t.name === name)?.inputSchema
  if (!spec || !isRecord(args)) throw new ToolError('Unknown tool or invalid arguments')
  for (const key of spec.required)
    if (!Object.hasOwn(args, key)) throw new ToolError(`Missing ${key}`)
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(spec.properties, key)) throw new ToolError(`Unknown argument ${key}`)
    if (key === 'dryRun') {
      if (typeof value !== 'boolean') throw new ToolError('Expected boolean dryRun')
      continue
    }
    if (key !== 'files' && (typeof value !== 'string' || !value.trim()))
      throw new ToolError(`Expected nonempty ${key}`)
  }
  const arg = (key: string) => (typeof args[key] === 'string' ? args[key] : '')
  switch (name) {
    case 'docs_search':
      return search(arg('query'))
    case 'docs_read': {
      const page = arg('page')
      if (!args.heading) return read(page)
      const section = sections(page).find((s) => s.heading === args.heading)
      if (!section) throw new ToolError('Heading not found')
      return section.text
    }
    case 'config':
      return entries(configSpec)
        .filter(([key]) => !args.key || args.key === key)
        .map(([key, s]) => ({
          key,
          type: describe(s),
          description: s.doc,
          default: 'default' in s ? s.default : undefined,
        }))
    case 'routes':
      return projectRoutes(root, arg('path'))
    case 'create_route':
      return {
        file: await generateRoute(
          root,
          arg('kind'),
          arg('id'),
          args.dryRun === true,
          arg('service') || undefined,
          arg('methods') || undefined,
        ),
      }
    case 'check': {
      const files: unknown = args.files
      if (
        files !== undefined &&
        (!Array.isArray(files) || !files.every((f: unknown) => typeof f === 'string'))
      )
        throw new ToolError('Expected file paths')
      return projectCheck(root, version, files)
    }
    case 'size': {
      const config = await projectTarget(root, arg('service') || undefined)
      const file = join(config.workDir, 'sizes.json')
      if (!existsSync(file)) throw new ToolError('Run fyrqo build first')
      const report: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!isRecord(report) || !isRecord(report.routes)) throw new ToolError('Invalid build report')
      if (!args.route) return report
      if (!Object.hasOwn(report.routes, arg('route'))) throw new ToolError('Unknown route')
      return report.routes[arg('route')]
    }
  }
  throw new ToolError('Unknown tool')
}

const content = (value: unknown) => [
  { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
]
const protocol = '2025-11-25'
const prompt =
  'Use the installed Fyrqo guide and routes first. Keep server data on the server. Use TSX and islands for controls. Run check and the project typecheck after edits.'

/** Handle a single JSON-RPC request. Notifications receive no response. */
export async function reply(root: string, version: string, request: unknown) {
  const msg = isRecord(request) ? request : {}
  const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null
  const error = (code: number, message: string) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  })
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return error(-32600, 'Invalid request')
  if (!Object.hasOwn(msg, 'id')) return
  if (id === null) return error(-32600, 'Invalid id')
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result })
  const p = isRecord(msg.params) ? msg.params : {}
  try {
    switch (msg.method) {
      case 'initialize':
        return ok({
          protocolVersion: protocol,
          serverInfo: { name: 'fyrqo', version },
          capabilities: { tools: {}, resources: {}, prompts: {} },
          instructions: prompt,
        })
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools })
      case 'tools/call':
        return ok({ content: content(await call(root, version, p.name, p.arguments ?? {})) })
      case 'prompts/list':
        return ok({ prompts: [{ name: 'fyrqo', description: 'Work on this Fyrqo app' }] })
      case 'prompts/get':
        return p.name === 'fyrqo'
          ? ok({ messages: [{ role: 'user', content: { type: 'text', text: prompt } }] })
          : error(-32602, 'Unknown prompt')
      case 'resources/list':
        return ok({
          resources: [
            { uri: 'fyrqo://app/routes', name: 'routes' },
            ...pages().map((name) => ({ name, uri: `fyrqo://docs/${name}` })),
          ],
        })
      case 'resources/read': {
        const uri = p.uri
        if (uri === 'fyrqo://app/routes')
          return ok({
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(await projectRoutes(root)),
              },
            ],
          })
        if (typeof uri !== 'string' || !uri.startsWith('fyrqo://docs/'))
          return error(-32602, 'Unknown resource')
        return ok({
          contents: [
            { uri, mimeType: 'text/markdown', text: read(uri.slice('fyrqo://docs/'.length)) },
          ],
        })
      }
      default:
        return error(-32601, 'Method not found')
    }
  } catch (e) {
    const message =
      e instanceof ToolError
        ? e.message
        : 'Project operation failed. Check the path and run fyrqo doctor locally.'
    return msg.method === 'tools/call'
      ? ok({ isError: true, content: content(message) })
      : error(-32602, message)
  }
}

/** Run the local tool server over stdio. Keep project logging out of the protocol stream. */
export async function mcp(root: string, version: string) {
  console.log = console.error
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      )
      continue
    }
    const response = await reply(root, version, message)
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
  }
}
