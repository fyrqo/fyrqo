// `fyrqo i18n translate`, `import`, `review` and `approve`: what a provider's answer must keep, what is saved of it, and
// what a run pays for. The provider is a function here: nothing leaves the machine.
import { afterAll, describe, expect, test } from 'bun:test'
import { type I18nConfig, loadConfig, resolveI18n } from '../../src/cli/config.ts'
import { i18nCommand } from '../../src/cli/i18n/command.ts'
import { extract, readCatalog, syncCatalogs } from '../../src/cli/i18n/index.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

type Ai = NonNullable<I18nConfig['ai']>

/** An app whose page has these texts, and what a provider that answers with `words` was asked for. */
async function app(texts: string[], words: Record<string, string>, settings: Partial<Ai> = {}) {
  const root = create({
    'src/routes/+page.tsx': `export default (props: { name: string }) => <main>
${texts.map((text) => `  <p>${text}</p>`).join('\n')}
</main>`,
  })
  const sent: string[][] = []
  const provider: Ai['provider'] = async ({ messages }) => {
    sent.push(messages.map((m) => m.id))
    return { translations: messages.map((m) => words[m.id] ?? `${m.id} (es)`) }
  }
  const ai = { include: ['src/**'], provider, ...settings }
  const i18n = resolveI18n(root, { source: 'en', locales: ['en', 'es'], ai })
  const config = { ...(await loadConfig(root)), i18n }
  syncCatalogs(i18n, extract(config, i18n).messages)
  const run = async (...args: string[]) => {
    const lines: string[] = []
    await i18nCommand(config, [...args, '--locale', 'es'], (line) => lines.push(line))
    return lines.join('\n')
  }
  const saved = () =>
    Object.fromEntries(
      readCatalog(i18n, 'es').entries.flatMap((e) =>
        e.msgstr.some(Boolean) ? [[e.msgid, [e.msgstr.join(' / '), ...e.flags].join(', ')]] : [],
      ),
    )
  return { root, i18n, config, sent, run, saved }
}

describe('the glossary', () => {
  test('holds for whole words, in scripts without spaces too', async () => {
    const right = {
      Profile: 'Perfil',
      'Upgrade to Pro': 'Pásate a Pro',
      升级到Pro版: 'Pásate a Pro',
      'Sign in with Google': 'Entra con Google',
    }
    const { run, saved } = await app(Object.keys(right), right, {
      glossary: { Pro: false, Go: false },
    })
    await run('translate')
    expect(Object.keys(saved()).sort()).toEqual(Object.keys(right).sort())
    await run('approve', '--key', 'Profile')
    expect(saved().Profile).toBe('Perfil')
  })
  test('a word that stays must be there; one with a translation is named in the review', async () => {
    const { run, saved } = await app(
      ['Your invoice', 'The invoices', 'No invoice yet'],
      {
        'Your invoice': 'Tu factura',
        'The invoices': 'Las facturas',
        'No invoice yet': 'Sin recibo',
      },
      { glossary: { invoice: 'Factura' } },
    )
    await run('translate')
    const review = await run('review')
    expect(review.split('\n').filter((line) => line.includes('glossary'))).toEqual([
      '  glossary: "invoice" is "Factura"',
    ])
    expect(review).toMatch(/Sin recibo\n {2}glossary:/)
    // A person decides: the hint stops nobody.
    await run('approve', '--all')
    expect(saved()['No invoice yet']).toBe('Sin recibo')
    const kept = await app(
      ['Upgrade to Pro'],
      { 'Upgrade to Pro': 'Pásate al plan' },
      { glossary: { Pro: false }, retries: 0 },
    )
    await expect(kept.run('translate')).rejects.toThrow('glossary: "Pro" stays as it is')
  })
})
