/** The guide's table of who can be the main server says what the build does. */
import { expect, test } from 'bun:test'
import { awsLambdaAdapter } from '../../src/adapters/aws-lambda/index.ts'
import { cloudflareAdapter } from '../../src/adapters/cloudflare/index.ts'
import { netlifyAdapter } from '../../src/adapters/netlify/index.ts'
import { vercelAdapter } from '../../src/adapters/vercel/index.ts'
import { checkAdapter } from '../../src/cli/config.ts'
import { LANGUAGES } from '../../src/cli/languages/index.ts'
import { mainsTable } from '../../src/cli/languages/mains.ts'

const RUNTIMES = ['ts', 'rust', 'duoryn'] as const

const rows = new Map(
  mainsTable(LANGUAGES)
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .map(([, name = '', ...cells]) => [name, cells]),
)

test('a host has the servers that its adapter can deploy', () => {
  const hosts = {
    Cloudflare: cloudflareAdapter(),
    Vercel: vercelAdapter(),
    Netlify: netlifyAdapter(),
    'AWS Lambda': awsLambdaAdapter(),
  }
  for (const [name, adapter] of Object.entries(hosts))
    for (const [i, runtime] of RUNTIMES.entries()) {
      const check = () => checkAdapter(adapter, runtime)
      if (rows.get(name)?.[i]?.startsWith('Yes')) expect(check).not.toThrow()
      else expect(check, `${name} ${runtime}`).toThrow('cannot deploy')
    }
})

test('Duoryn is main on Linux with an x86-64 processor alone, and runs everywhere', () => {
  const main = [...rows].filter(([, cells]) => cells[2]?.startsWith('Yes')).map(([name]) => name)
  expect(main).toEqual(['Linux, x86-64'])
  expect(rows.get('macOS')?.[2]).toBe('No: Duoryn has no native form for macOS')
  for (const [name, cells] of [...rows].slice(2))
    expect(
      cells.some((cell) => /Duoryn (as|compiled)|in Bun/.test(cell)),
      name,
    ).toBe(true)
})
