// `_headers` with each path once. Cloudflare Pages reads the last block of a path alone; Workers and Netlify join them.
import { describe, expect, test } from 'bun:test'
import { eachPathOnce } from '../../../src/adapters/utils/header-blocks.ts'
import { headersFile } from '../../../src/adapters/utils/index.ts'
import { resolveHeaders } from '../../../src/config/headers.ts'

interface Rule {
  path: string
  lines: string[]
}
const rulesOf = (text: string): Rule[] => {
  const rules: Rule[] = []
  for (const line of text.split('\n'))
    if (line.startsWith('/')) rules.push({ path: line, lines: [] })
    else if (line.trim() && !line.startsWith('#')) rules.at(-1)?.lines.push(line.trim())
  return rules
}

/** What a host sends for `address`. `pages`: the last block of a path is the only one, at the place of the first. */
function sent(text: string, address: string, pages: boolean): Record<string, string> {
  let rules = rulesOf(text)
  if (pages) rules = [...new Map(rules.map((rule) => [rule.path, rule])).values()]
  const headers = new Map<string, string>()
  for (const { path, lines } of rules) {
    const pattern = path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')
    if (!new RegExp(`^${pattern}$`).test(address)) continue
    for (const line of lines)
      if (line.startsWith('!')) headers.delete(line.slice(1).trim().toLowerCase())
    for (const line of lines) {
      const [, name = '', value = ''] = /^([^!:][^:]*): (.*)$/.exec(line) ?? []
      const was = headers.get(name.toLowerCase())
      if (name) headers.set(name.toLowerCase(), was === undefined ? value : `${was}, ${value}`)
    }
  }
  return Object.fromEntries([...headers].sort())
}

const ADDRESSES = ['/', '/about', '/admin', '/admin/', '/admin/a', '/admin/a/b', '/docs/a.pdf']

describe('each path once', () => {
  test('a rule for every page beside `security` keeps the headers of both', () => {
    const text = headersFile({
      headers: [
        { path: '/*', set: { 'Content-Security-Policy': 'a', 'X-Frame-Options': 'DENY' } },
        { path: '/**', set: { 'X-Own': '1' } },
      ],
    })
    expect(text.split('\n').filter((line) => line === '/*')).toHaveLength(1)
    expect(sent(text, '/about', true)).toEqual({
      'content-security-policy': 'a',
      'x-frame-options': 'DENY',
      'x-own': '1',
    })
  })

  test('a file with no path twice stays as it is, with its comments', () => {
    const text = '# all\n/*\n  A: 1\n\n# some\n/a\n    ! A\n'
    expect(eachPathOnce(text)).toBe(text)
  })

  test('comments and absolute addresses are kept', () => {
    const text = '/*\n  A: 1\n# my own\n/*\n  B: 2\nhttps://a.example/*\n  C: 3\n# end\n'
    expect(eachPathOnce(text)).toBe(
      '# my own\n/*\n  A: 1\n  B: 2\nhttps://a.example/*\n  C: 3\n# end\n',
    )
  })

  test('what an app takes away or sets in its own file counts', () => {
    const text = eachPathOnce('/*\n  A: 1\n  B: 1\n/admin/*\n  ! A\n  A: 2\n/*\n  ! A\n  A: 3\n')
    expect(text).toBe('/*\n  B: 1\n  ! A\n  A: 3\n/admin/*\n  ! A\n  A: 3\n')
  })

  test('written again, nothing changes', () => {
    const own = '/*\n  X-Frame-Options: SAMEORIGIN\n  ! B\n'
    const ours = '/*\n  X-Frame-Options: DENY\n  B: 1\n  C: 1\n'
    const once = eachPathOnce(ours + own)
    expect(eachPathOnce(ours + once)).toBe(once)
  })

  // Every order of up to four rules out of these, against the servers' own rule: the last one that matches wins.
  test('any rules in any order: Pages, Workers and the servers send the same', () => {
    const paths = ['/*', '/admin/**', '/admin', '/admin/a', '/docs/*', '/about']
    const says = [
      { set: { A: '1' } },
      { set: { A: '2', B: '2' } },
      { set: { B: '3' }, remove: ['A'] },
      { set: { C: '4' } },
    ]
    let seed = 7
    const pick = <T>(from: readonly T[]): T => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      const one = from[Math.floor((seed / 2147483648) * from.length)]
      if (one === undefined) throw new Error('empty')
      return one
    }
    for (let i = 0; i < 3000; i++) {
      const headers = Array.from({ length: 2 + (i % 4) }, () => ({
        path: pick(paths),
        ...pick(says),
      }))
      const text = headersFile({ headers })
      const names = rulesOf(text).map((rule) => rule.path)
      expect(new Set(names).size).toBe(names.length)
      for (const address of ADDRESSES) {
        const wanted = Object.fromEntries(
          [...resolveHeaders(headers, address)].flatMap(([name, value]) =>
            value === null ? [] : [[name, value]],
          ),
        )
        const why = `${address} of ${JSON.stringify(headers)}\n${text}`
        expect({ why, ...sent(text, address, true) }).toEqual({ why, ...wanted })
        expect({ why, ...sent(text, address, false) }).toEqual({ why, ...wanted })
      }
    }
  })
})
