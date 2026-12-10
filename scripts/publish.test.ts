import { describe, expect, test } from 'bun:test'
import { type Manifest, order, problems, tagEvent } from './publish'

const pkg = (name: string, deps: string[] = []) => ({ name, version: '0.1.0', dir: name, deps })

describe('publish order', () => {
  test('dependencies come before the packages that use them', () => {
    const names = order([
      pkg('fyrqo', ['@fyrqo/cli', '@fyrqo/core']),
      pkg('@fyrqo/cli', ['@fyrqo/core', 'oxc-parser']),
      pkg('@fyrqo/core'),
    ]).map((p) => p.name)
    expect(names).toEqual(['@fyrqo/core', '@fyrqo/cli', 'fyrqo'])
  })
  test('a cycle is an error naming the path', () => {
    expect(() => order([pkg('a', ['b']), pkg('b', ['a'])])).toThrow('a → b → a')
  })
})

describe('publish problems', () => {
  const m = (over: Partial<Manifest>): Manifest => ({
    name: 'x',
    version: '0.1.0',
    license: 'MIT',
    description: 'd',
    ...over,
  })
  test('a package without a README is refused', () => {
    expect(problems(m({}), new Map(), false)).toEqual([
      "x: no README.md (it is the package's page on npm)",
    ])
  })
  test('missing licence or description, or a private dependency', () => {
    const all = new Map([['secret', m({ name: 'secret', private: true })]])
    expect(problems(m({}), all)).toEqual([])
    expect(
      problems(
        { name: 'x', version: '0.1.0', description: 'd', dependencies: { secret: '1' } },
        all,
      ),
    ).toEqual(['x: no license', 'x depends on private secret'])
  })
})

describe('release output', () => {
  test('one git-tag event per published package, as changesets/action reads CHANGESETS_OUTPUT', () => {
    const line = tagEvent('@fyrqo/dom', '0.4.0')
    expect(line.endsWith('\n')).toBe(true)
    expect(JSON.parse(line)).toEqual({
      type: 'git-tag',
      tag: '@fyrqo/dom@0.4.0',
      packageName: '@fyrqo/dom',
    })
  })
})
