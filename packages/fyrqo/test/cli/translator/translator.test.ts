import { afterAll, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { TRANSLATOR_ENGINE, TRANSLATOR_MODELS } from '#config/defaults-translator'
import { translatorHandler, translatorOptions } from '../../../src/cli/translator/command.ts'
import { fromHtml, toHtml } from '../../../src/cli/translator/engine.ts'
import { ModelStore, tarFiles } from '../../../src/cli/translator/models.ts'
import { Overloaded } from '../../../src/cli/translator/pool.ts'

const folder = mkdtempSync(join(tmpdir(), 'fyrqo-translator-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

test('a message becomes HTML of the engine and comes back', () => {
  for (const message of [
    'Plain & simple \\<b> \\{x}',
    'A <0>bold</0> word, an <1/> and {name}',
    '<0>All & of it</0>',
    'Typed \\\\<0>twice</0>',
  ]) {
    const { html, isMarked } = toHtml(message)
    expect(fromHtml(html, message)).toBe(message)
    if (!isMarked) expect(html).not.toContain('\\')
  }
  expect(toHtml('A <0>b</0> & {n}').html).toBe('A <b id="0">b</b> &amp; <img id="{n}">')
})

const model = new TextEncoder().encode('weights')
const list = (hash = createHash('sha256').update(model).digest('hex')) => {
  const one = (from: string, to: string, files: object, releaseStatus = 'Release') => ({
    sourceLanguage: from,
    targetLanguage: to,
    releaseStatus,
    files,
  })
  const files = (name: string) => ({
    model: { path: `${name}/model.gz`, uncompressedHash: hash },
    lexicalShortlist: { path: `${name}/lex.gz` },
    vocab: { path: `${name}/vocab.gz` },
  })
  return {
    baseUrl: 'https://models.test',
    models: {
      'en-de': [
        one('en', 'de', files('old'), 'Nightly'),
        one('en', 'de', files('best')),
        one('en', 'de', files('tiny')),
      ],
      'fr-en': [one('fr', 'en', files('fr'))],
      'en-pt': [one('en', 'pt', files('pt'))],
      'en-nb': [one('en', 'nb', files('nb'))],
      'en-zh': [one('en', 'zh', files('zh'))],
      'en-zh_hant': [
        one('en', 'zh_hant', {
          ...files('hant'),
          vocab: undefined,
          srcVocab: { path: 's.gz' },
          trgVocab: { path: 't.gz' },
        }),
      ],
    },
  }
}
/** A store whose network is this table. */
function store(name: string, answers: (url: string) => Response | undefined) {
  const asked: string[] = []
  const get = async (url: string) => {
    asked.push(url)
    return answers(url) ?? new Response('', { status: 404 })
  }
  return { asked, store: new ModelStore(join(folder, name), () => {}, get) }
}
const mozilla = (hash?: string) => (url: string) =>
  url === TRANSLATOR_MODELS ? Response.json(list(hash)) : new Response(gzipSync(model))

test('the way from one language to another: direct, or through English', async () => {
  const { store: models } = store('ways', mozilla())
  await models.open()
  expect(models.way('en', 'de')).toEqual(['en-de'])
  expect(models.way('en-GB', 'pt-BR')).toEqual(['en-pt'])
  expect(models.way('fr', 'de-AT')).toEqual(['fr-en', 'en-de'])
  expect(models.way('en', 'no')).toEqual(['en-nb'])
  expect(models.way('en', 'zh-CN')).toEqual(['en-zh'])
  expect(models.way('en', 'zh-TW')).toEqual(['en-zh_hant'])
  expect(models.way('de', 'de-CH')).toEqual([])
  expect(models.way('de', 'en')).toBeUndefined()
  expect(models.languages()).toEqual({
    from: ['en', 'fr'],
    to: ['de', 'en', 'nb', 'pt', 'zh', 'zh_hant'],
  })
})

test('a model is fetched once, checked, and there without a network afterwards', async () => {
  const { asked, store: models } = store('once', mozilla())
  await models.open()
  const [a, b] = await Promise.all([models.files('en-de'), models.files('en-de')])
  expect(a).toBe(b)
  expect(readFileSync(a.model, 'utf8')).toBe('weights')
  expect(asked.slice(1).sort()).toEqual(
    ['lex', 'model', 'vocab'].map((f) => `https://models.test/best/${f}.gz`),
  )
  expect((await models.files('en-zh_hant')).vocabularies).toHaveLength(2)
  const { store: later } = store('once', () => undefined)
  await later.open()
  expect(await later.files('en-de')).toEqual(a)
  const { store: other } = store('never', () => undefined)
  await expect(other.open()).rejects.toThrow('answered 404')
})

test('a file with another content than Mozilla or npm lists is refused and not kept', async () => {
  const { store: models } = store('wrong', (url) =>
    url === TRANSLATOR_ENGINE ? new Response(gzipSync(model)) : mozilla('0'.repeat(64))(url),
  )
  await models.open()
  await expect(models.files('en-de')).rejects.toThrow('its hash differs')
  await expect(models.engine()).rejects.toThrow('is not the file this version was made for')
  const names = [...new Bun.Glob('*').scanSync(join(folder, 'wrong'))]
  expect(names.filter((n) => /\.model\.|engine/.test(n))).toEqual([])
  expect(existsSync(join(folder, 'wrong', 'models.json'))).toBe(true)
})

test('the files of a tar archive', async () => {
  const archive = new Bun.Archive({ 'package/a.txt': 'one', 'package/long.txt': 'x'.repeat(1000) })
  const files = tarFiles(await archive.bytes())
  expect([...files].map(([n, b]) => [n, b.length])).toEqual([
    ['package/a.txt', 3],
    ['package/long.txt', 1000],
  ])
})

test('the options: no address for everybody without a key, and no unknown or wrong ones', () => {
  const read = (args: string[], env: Record<string, string> = {}) =>
    translatorOptions(args, env, { cpu: 10, memory: 64e9 })
  expect(read([], { XDG_CACHE_HOME: '/c' })).toEqual({
    port: 8790,
    host: '127.0.0.1',
    folder: '/c/fyrqo/translator',
    workers: 9,
    languages: [],
    fetchOnly: false,
  })
  expect(() => read(['--host', '0.0.0.0'])).toThrow('Set MOZILLA_KEY')
  // Little memory means fewer workers, and always one.
  const workers = (memory: number) => translatorOptions([], {}, { cpu: 10, memory }).workers
  expect([4e9, 5e8].map(workers)).toEqual([4, 1])
  expect(read(['--host', '0.0.0.0', '--languages', 'de,ta'], { MOZILLA_KEY: 'k' })).toMatchObject({
    key: 'k',
    languages: ['de', 'ta'],
  })
  expect(() => read(['--prot', '1'])).toThrow('Unknown option --prot')
  for (const bad of ['0', 'x', '70000']) expect(() => read(['--port', bad])).toThrow('--port')
  expect(() => read(['--port'])).toThrow('--port needs a value')
})

test('the server: the key, the languages, and what it cannot do', async () => {
  const logs: string[] = []
  const handle = translatorHandler(
    {
      translate: async (_from, to, texts) => {
        if (to === 'fr') throw new Overloaded('Too many texts are waiting')
        if (to === 'es') throw new Error('secret detail')
        return to === 'de' ? texts.map((t) => t.toUpperCase()) : undefined
      },
    },
    { languages: () => ({ from: ['en'], to: ['de'] }) },
    { key: 'right' },
    (m) => logs.push(m),
  )
  const ask = async (path: string, body?: unknown, key = 'right') => {
    const response = await handle(
      new Request(`http://x${path}`, {
        headers: { authorization: `Bearer ${key}` },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      }),
    )
    return [response.status, await response.text()] as const
  }
  const texts = (to: string) => ({ from: 'en', to, texts: ['a'] })
  expect(await ask('/health', undefined, '')).toEqual([200, 'ok'])
  expect((await ask('/translate', texts('de'), 'wrong'))[0]).toBe(401)
  expect((await ask('/languages', undefined, ''))[0]).toBe(401)
  expect(await ask('/translate', texts('de'))).toEqual([200, '{"texts":["A"]}'])
  expect((await ask('/translate', texts('tlh')))[0]).toBe(422)
  expect((await ask('/translate', texts('fr')))[0]).toBe(503)
  const [status, said] = await ask('/translate', texts('es'))
  expect([status, said.includes('secret')]).toEqual([500, false])
  expect(logs).toEqual(['en to es failed: secret detail'])
  for (const bad of [null, {}, { ...texts('de'), texts: [1] }, texts('not a language')])
    expect((await ask('/translate', bad))[0]).toBe(400)
  expect((await ask('/translate'))[0]).toBe(405)
  expect((await ask('/other'))[0]).toBe(404)
})
