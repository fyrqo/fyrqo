import { afterAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { typeGenerators } from '../../src/cli/type-generators.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('sync runs repository commands in order, as literal arguments, before scanning routes', async () => {
  const root = create({
    'fyrqo.config.ts': `export default { types:{generate:[['bun','prepare.ts','A && B'],['bun','write.ts']]}}`,
    'prepare.ts': `await Bun.write("step.txt", process.argv[2])`,
    'write.ts': `if(await Bun.file("step.txt").text()!=="A && B")throw Error("arguments")
    await Bun.write("src/routes/report/+page.tsx","export default function Report(){ return <h1/> }")`,
  })
  const run = Bun.spawnSync(['bun', join(import.meta.dir, '../../bin/fyrqo.ts'), 'sync'], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(run.exitCode, run.stderr.toString()).toBe(0)
  expect(readFileSync(join(root, '.fyrqo/types/routes.d.ts'), 'utf8')).toContain('/report')
})

test('a shared dev runner serializes inputs, coalesces services and retries failures', async () => {
  const root = create({
    'fyrqo.config.ts': `export default { types:{ generate:[['bun','generate.ts','private-arg']],inputs:['schema.json']}}`,
    'schema.json': '{"name":"First"}',
    'generate.ts': `import {appendFileSync} from "node:fs"
    const {name} = await Bun.file("schema.json").json()
    if(!name)process.exit(3)
    appendFileSync("runs", name+"\\n")`,
  })
  const config = await loadConfig(root, 'dev')
  const run = typeGenerators()
  const file = join(root, 'schema.json')
  await Promise.all([run(config), run(config)])
  expect(await run(config)).toBe(false)
  writeFileSync(file, '{}')
  await expect(run(config)).rejects.toThrow('types.generate[0] exited with status 3')
  await expect(run(config)).rejects.toThrow('status 3')
  writeFileSync(file, '{"name":"Second"}')
  await Promise.all([run(config), run(config)])
  expect(readFileSync(join(root, 'runs'), 'utf8')).toBe('First\nSecond\n')
})

test('configuration rejects empty commands and malformed argument lists', async () => {
  for (const generate of ['[]', '[[]]', "[[ ' ' ]]", "['echo hi']", "[['bun',1]]"]) {
    const root = create({ 'fyrqo.config.ts': `export default { types:{generate:${generate}}}` })
    await expect(loadConfig(root)).rejects.toThrow('generate')
  }
})
