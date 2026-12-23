import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const GUIDE = join(import.meta.dir, '..', '..', '..', '..', '..', 'docs', 'guide')

const read = (page: string): string => readFileSync(join(GUIDE, page), 'utf8')

/** Every page of the guide. */
export const pages = (): string[] => readdirSync(GUIDE).filter((file) => file.endsWith('.md'))

/** A guide page's text before its first section. */
export const intro = (page: string): string => read(page).split('\n## ', 1)[0] ?? ''

/** A guide page's text under `heading`, down to the next heading of its level or above. */
export function section(page: string, heading: string): string {
  const text = read(page)
  const start = text.indexOf(`\n${heading}\n`)
  if (start < 0) throw new Error(`docs/guide/${page} has no heading "${heading}"`)
  const level = heading.indexOf(' ')
  const rest = text.slice(start + heading.length + 2)
  const end = rest.search(new RegExp(`^#{1,${level}} `, 'm'))
  return end < 0 ? rest : rest.slice(0, end)
}

/** `// src/hooks.ts: the other half`, above the code of an untitled sample. */
const PATH = /^\/\/ ((?:src\/[\w./[\]()+-]+|fyrqo\.config)\.tsx?)\b/

/**
 * The code samples in `text` as printed, by their `title` or the path in their first line. One with neither goes by
 * its place: `0`, `1`…
 */
export function samples(text: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [i, { title, code }] of blocks(text).entries())
    found[title ?? PATH.exec(code)?.[1] ?? i] = code
  return found
}

/** The TypeScript samples of a whole page. */
export const typescript = (page: string): string[] =>
  blocks(read(page))
    .filter(({ language }) => /^tsx?$/.test(language))
    .map(({ code }) => code)

function blocks(text: string): { language: string; title: string | undefined; code: string }[] {
  const fence = /^( *)```(\w+)(?: title="([^"]+)")?\n([\s\S]*?)^\1```$/gm
  return [...text.matchAll(fence)].map(([, indent = '', language = '', title, code = '']) => ({
    language,
    title,
    code: code.replace(new RegExp(`^${indent}`, 'gm'), ''),
  }))
}

/** A sample's file with an import for each of `names` it uses and does not import itself, as a reader adds them. */
export function withImports(code: string, names: Record<string, string>): string {
  const imported = [...code.matchAll(/^import [\s\S]*? from /gm)].join('\n')
  const lines = Object.entries(names)
    .filter(([name]) => {
      const word = new RegExp(`\\b${name}\\b`)
      return word.test(code) && !word.test(imported)
    })
    .map(([name, from]) => `import { ${name} } from '${from}'\n`)
  return lines.join('') + code
}
