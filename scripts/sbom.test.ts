import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isRecord } from '../packages/fyrqo/src/config/guards.ts'
import { manifests, tarballName } from './publish.ts'
import { writeSboms } from './sbom.ts'

const dirs: string[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-sbom-'))
  dirs.push(dir)
  return dir
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('one SBOM per public npm package, named like its tarball, the same bytes on every run', () => {
  const fyrqo = manifests().get('fyrqo')
  if (!fyrqo) throw new Error('no fyrqo package')
  // A stand-in tarball: the subject's hash is the file's.
  const tarballs = temp()
  writeFileSync(join(tarballs, tarballName('fyrqo', fyrqo.version)), 'tarball bytes')
  const options = { crates: false, tarballs, timestamp: '2026-01-01T00:00:00Z' }
  const [a, b] = [temp(), temp()]
  const files = writeSboms(a, options)
  writeSboms(b, options)
  const public_ = [...manifests().values()].filter((m) => !m.private)
  expect(files.sort()).toEqual(
    public_.map((m) => tarballName(m.name, m.version).replace(/\.tgz$/, '.cdx.json')).sort(),
  )
  for (const f of files) expect(readFileSync(join(a, f))).toEqual(readFileSync(join(b, f)))
  const doc: unknown = JSON.parse(readFileSync(join(a, `fyrqo-${fyrqo.version}.cdx.json`), 'utf8'))
  if (!isRecord(doc)) throw new Error('not an object')
  expect(doc.metadata).toMatchObject({
    timestamp: '2026-01-01T00:00:00Z',
    // The Bun a rebuild needs for the same bytes.
    tools: { components: [{ name: 'fyrqo' }, { name: 'bun', version: Bun.version }] },
    component: {
      name: 'fyrqo',
      version: fyrqo.version,
      purl: `pkg:npm/fyrqo@${fyrqo.version}`,
      licenses: [{ expression: 'MIT' }],
      hashes: [
        {
          alg: 'SHA-256',
          content: new Bun.CryptoHasher('sha256').update('tarball bytes').digest('hex'),
        },
      ],
    },
  })
  // What installing fyrqo brings: its dependencies, none of the repository's build tools.
  const names = Array.isArray(doc.components)
    ? doc.components.map((c) => (isRecord(c) ? c.name : undefined))
    : []
  expect(names).toContain('oxc-parser')
  expect(names).not.toContain('typescript')
  expect(names).not.toContain('@biomejs/biome')
})
