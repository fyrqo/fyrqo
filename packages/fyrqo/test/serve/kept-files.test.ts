/** What a server keeps in the folder for temporary files stays there, though the system deletes old files. */
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keepFiles } from '../../src/serve/hosts/kept-files.ts'

test('the files of a folder are as new as it is in use, until that ends', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'fyrqo-kept-'))
  const places = ['begun', 'copies', '.'].map((name) => join(folder, name))
  const old = new Date(Date.now() - 11 * 86_400_000)
  const age = (): void => {
    for (const place of places) utimesSync(place, old, old)
  }
  const areNew = (): boolean => places.every((place) => statSync(place).mtime > old)
  try {
    writeFileSync(join(folder, 'begun'), '')
    mkdirSync(join(folder, 'copies'))
    age()
    const end = keepFiles(folder, 5)
    for (let i = 0; i < 200 && !areNew(); i++) await Bun.sleep(5)
    expect(areNew()).toBe(true)
    end()
    age()
    await Bun.sleep(40)
    expect(areNew()).toBe(false)
    // A folder that is gone is no reason to stop.
    rmSync(folder, { recursive: true })
    const ends = keepFiles(folder, 1)
    await Bun.sleep(10)
    ends()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
