import { expect, test } from 'bun:test'
import { memoryKv } from '#data'
import { type TranslationProvider, translate, translationStore } from '#i18n'

test('only known keys may be queued, ordered by demand and fenced against late writers', async () => {
  const kv = memoryKv()
  const store = translationStore({ namespace: 'one', keys: { fr: ['a', 'b'] }, kv })
  const { queue } = store
  await expect(queue.request('fr', 'unexpected')).rejects.toThrow('Unknown translation key')
  await expect(queue.request('invalid', 'a')).rejects.toThrow('Unknown translation locale')
  await Promise.all(['a', 'b', 'b'].map((k) => queue.request('fr', k)))
  expect(await queue.waiting('fr')).toEqual(['b', 'a'])
  const earlier = await queue.claim('fr', ['b'])
  if (!earlier) throw new Error('expected lease')
  expect(await queue.claim('fr', ['a', 'b'])).toBeNull()
  expect(await queue.waiting('fr')).toEqual(['a'])
  expect(await queue.finish('fr', earlier, [])).toBe(true)
  const lease = await queue.claim('fr', ['b'])
  if (!lease) throw new Error('expected lease')
  expect(await queue.finish('fr', earlier, [{ key: 'b', value: 'late' }])).toBe(false)
  expect(await queue.finish('fr', lease, [{ key: 'b', value: 'Bonjour' }])).toBe(true)
  expect(await store.pending('fr')).toEqual(['b'])
  expect(await store.get('fr', 'b')).toBe('Bonjour')
  expect(
    await translationStore({ namespace: 'two', keys: { fr: ['b'] }, kv }).get('fr', 'b'),
  ).toBeNull()
})

test('dynamic text is explicit, cache keys are language-specific and bounds precede dispatch', async () => {
  let calls = 0
  const provider: TranslationProvider = async (batch) => {
    calls++
    return { translations: [batch.locale + ' ' + batch.messages[0]?.id] }
  }
  const options = { from: 'en', to: 'es', provider, cache: memoryKv(), maxBytes: 4 }
  expect(await translate('yes', options)).toBe('es yes')
  expect(await translate('yes', options)).toBe('es yes')
  expect(await translate('yes', { ...options, to: 'fr' })).toBe('fr yes')
  expect(await translate('yes', { ...options, to: 'en' })).toBe('yes')
  await expect(translate('longer', options)).rejects.toThrow('maxBytes')
  await expect(translate('yes', { ...options, signal: AbortSignal.abort() })).rejects.toThrow()
  expect(calls).toBe(2)
})
