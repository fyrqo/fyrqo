import { hostPaths, otherSpelling, overlap } from '#config/paths'
import type { HeadersContext } from './index.ts'
import { staticRules } from './rules.ts'

/** The rules of a build as the text of `_headers`, one after the other: a path can be there more than once. */
export function headerBlocks(ctx: HeadersContext): string {
  const rules = staticRules(ctx)
  const lines: string[] = []
  rules.forEach((rule, i) => {
    const before = rules.slice(0, i).filter((r) => overlap(r, rule))
    const setBefore = (name: string): boolean =>
      before.some((r) =>
        Object.keys(r.set ?? {}).some((n) => n.toLowerCase() === name.toLowerCase()),
      )
    /** `again`: for the other spelling of the path before, which some hosts take for the same path. */
    const add = (path: string, again: boolean): void => {
      const body: string[] = []
      for (const [name, value] of Object.entries(rule.set ?? {})) {
        if (again || setBefore(name)) body.push(`  ! ${name}`)
        body.push(`  ${name}: ${value}`)
      }
      for (const name of rule.remove ?? []) body.push(`  ! ${name}`)
      if (body.length > 0) lines.push(path, ...body)
    }
    for (const path of hostPaths(rule)) {
      add(path, false)
      const other = otherSpelling(path)
      if (other) add(other, true)
    }
  })
  return `${lines.join('\n')}\n`
}

/** One header rule of a `_headers` file: a path, and what it says of each header, in order. */
interface Block {
  path: string
  /** The comments before it. */
  notes: string[]
  lines: Line[]
}

interface Line {
  /** The header in lower case. */
  name: string
  /** `! Name`: takes away what the blocks before gave. */
  remove: boolean
  text: string
}

const PATH = /^(?:\/|\w+:\/\/)/

function parse(text: string): { blocks: Block[]; rest: string[] } {
  const blocks: Block[] = []
  let notes: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const block = blocks.at(-1)
    if (line.startsWith('#')) notes.push(line)
    else if (PATH.test(line)) {
      blocks.push({ path: line, notes, lines: [] })
      notes = []
    } else if (block) {
      const remove = line.startsWith('!')
      const name = (remove ? line.slice(1) : (line.split(':')[0] ?? '')).trim().toLowerCase()
      block.lines.push({ name, remove, text: `  ${line}` })
    }
  }
  return { blocks, rest: notes }
}

/** The addresses that stand for those a path of `_headers` is for: `*` is any text, `:name` a part. */
const samples = (path: string): string[] =>
  ['', 'a', 'a/b.c'].map((text) => path.replaceAll('*', text).replace(/:\w+/g, 'a'))

/** Whether the block of `wide` is for every address of `path`. */
function covers(wide: string, path: string): boolean {
  if (!wide.startsWith('/') || !path.startsWith('/')) return false
  const parts = wide.split(/(\*|:\w+)/)
  const source = parts.map((part, i) => {
    if (i % 2) return part === '*' ? '.*' : '[^/]+'
    return part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  })
  const pattern = new RegExp(`^${source.join('')}$`)
  return samples(path).every((address) => pattern.test(address))
}

/** Says `added` in a block, after what it says already. */
function say(block: Block, added: readonly Line[]): void {
  for (const line of added) {
    if (line.remove) block.lines = block.lines.filter((l) => l.name !== line.name)
    if (!block.lines.some((l) => l.text === line.text)) block.lines.push(line)
  }
}

/** What a later block for more addresses changes in one before it for fewer. */
function sayInside(block: Block, later: readonly Line[]): void {
  const removed = (lines: readonly Line[], name: string) =>
    lines.some((l) => l.remove && l.name === name)
  for (const name of new Set(block.lines.map((l) => l.name))) {
    // Where neither takes the header away, the host joins the values of both blocks.
    if (removed(later, name) || removed(block.lines, name))
      say(
        block,
        later.filter((l) => l.name === name),
      )
  }
}

/**
 * The same `_headers` with each path once. Cloudflare Pages reads the last block of a path alone, so a second one for
 * `/*` took the headers of the first from every page. A file that names no path twice stays as it is.
 */
export function eachPathOnce(text: string): string {
  const { blocks, rest } = parse(text)
  if (new Set(blocks.map((b) => b.path)).size === blocks.length) return text
  // Blocks for more addresses stand before those for fewer, so what the last one says holds.
  const out: Block[] = []
  for (const block of blocks) {
    const inner = out.filter((b) => b.path !== block.path && covers(block.path, b.path))
    for (const b of inner) sayInside(b, block.lines)
    const same = out.find((b) => b.path === block.path)
    if (same) {
      same.notes.push(...block.notes)
      say(same, block.lines)
      continue
    }
    const [first] = inner
    const copy = { ...block, lines: [...block.lines] }
    out.splice(first ? out.indexOf(first) : out.length, 0, copy)
  }
  const lines = out.flatMap((b) => [...b.notes, b.path, ...b.lines.map((l) => l.text)])
  return `${[...lines, ...rest].join('\n')}\n`
}
