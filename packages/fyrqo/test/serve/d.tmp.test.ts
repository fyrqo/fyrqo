import { afterAll, test } from 'bun:test'
import { join } from 'node:path'
import { endProcesses, serveProcess } from './processes.ts'

afterAll(endProcesses)
const app = `(await import(${JSON.stringify(join(import.meta.dir, 'aside-app.ts'))})).app`
test('d', async () => {
  const s = await serveProcess('deno', app, { workers: 4 })
  await s.pids(4)
  let stop = false,
    q = 0,
    l = 0
  const loop = (p: string, long: boolean) => async () => {
    while (!stop) {
      await fetch(s.url + p)
        .then((r) => r.text())
        .catch(() => {})
      if (long) l++
      else q++
    }
  }
  const all = [...Array(16)]
    .map(loop('/long/100', true))
    .concat([...Array(32)].map(loop('/quick', false)))
  const said: string[] = []
  for (let i = 0; i < 9; i++) {
    q = l = 0
    await Bun.sleep(1000)
    said.push(`${q}/${l}`)
  }
  stop = true
  await Promise.all(all)
  console.log(said.join(' '))
  console.log(
    s
      .log()
      .split('\n')
      .filter((x) => /^[LJ] |error/.test(x))
      .slice(0, 45)
      .join('\n'),
  )
}, 40000)
