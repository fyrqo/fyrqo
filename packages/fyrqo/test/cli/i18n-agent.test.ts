import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentPrompt, askAgent } from '../../src/cli/i18n/agent.ts'

const bin = mkdtempSync(join(tmpdir(), 'fyrqo-agents-'))
const path = process.env.PATH
afterAll(() => {
  process.env.PATH = path
  rmSync(bin, { recursive: true, force: true })
})

/** A program of this name that keeps how it was called, then runs `code`. */
function program(name: string, code: string) {
  const seen = join(bin, `${name}.seen.json`)
  writeFileSync(
    join(bin, name),
    `#!${process.execPath}
const args = process.argv.slice(2)
const given = await Bun.stdin.text()
await Bun.write(${JSON.stringify(seen)}, JSON.stringify({ args, given, cwd: process.cwd(), files: [...new Bun.Glob('*').scanSync('.')] }))
const answer = { translations: ['Speichern'] }
${code}`,
  )
  chmodSync(join(bin, name), 0o755)
  // Only this folder: a test never reaches an agent somebody is signed in to.
  process.env.PATH = bin
  return () => JSON.parse(readFileSync(seen, 'utf8'))
}
const batch = {
  from: 'en',
  locale: 'de',
  messages: [{ id: 'Save', notes: [], references: ['src/secret/path.tsx:1'] }],
}

test('codex answers into a file, in a folder of its own that is gone afterwards', async () => {
  const seen = program(
    'codex',
    "await Bun.write(args[args.indexOf('--output-last-message') + 1], JSON.stringify(answer))",
  )
  expect(
    await askAgent({ agent: 'codex', model: 'm' }, batch, AbortSignal.timeout(20_000)),
  ).toEqual({
    translations: ['Speichern'],
  })
  const { args, given, cwd, files } = seen()
  expect(args).toContain('read-only')
  expect(args.slice(-3)).toEqual(['--model', 'm', '-'])
  expect(given).not.toContain('secret')
  expect(files).toEqual(['schema.json'])
  expect(existsSync(cwd)).toBe(false)
}, 30_000)

test('claude answers in its output and has no tools', async () => {
  const seen = program(
    'claude',
    'console.log(JSON.stringify({ result: "", structured_output: answer }))',
  )
  expect(await askAgent({ agent: 'claude' }, batch, AbortSignal.timeout(20_000))).toEqual({
    translations: ['Speichern'],
  })
  const { args } = seen()
  expect(args[args.indexOf('--tools') + 1]).toBe('')
  expect(args).not.toContain('--model')
}, 30_000)

test('an agent that fails is an error, and leaves no folder', async () => {
  const seen = program('codex', 'process.exit(1)')
  await expect(askAgent({ agent: 'codex' }, batch, AbortSignal.timeout(20_000))).rejects.toThrow(
    'codex ended',
  )
  expect(existsSync(seen().cwd)).toBe(false)
}, 30_000)

test('the prompt names the plural forms, addresses and glossary only where they are needed', () => {
  const plain = agentPrompt(batch)
  expect(plain).toContain('exactly 1 entries')
  expect(plain).not.toMatch(/"plural"|"route"|"glossary"/)
  const full = agentPrompt({
    ...batch,
    categories: ['one', 'few', 'other'],
    glossary: { Pro: false },
    instructions: 'Use the formal form.',
    messages: [
      { id: '{n} file', plural: '{n} files', notes: ['In the list'], references: [] },
      { id: 'pricing', context: 'route', notes: [], references: [] },
    ],
  })
  for (const part of [
    'one, few, other',
    'hyphens',
    '"glossary":{"Pro":false}',
    'formal form',
    'In the list',
  ])
    expect(full).toContain(part)
})
