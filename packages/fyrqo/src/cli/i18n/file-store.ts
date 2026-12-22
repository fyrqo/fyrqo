import { type Database, sqlite } from '#data'
import { type TranslationStore, translationStore } from '#i18n'

function storage(db: Database) {
  return {
    async get(key: string): Promise<unknown> {
      const [row] = await db.query<{ json: string }>(
        'SELECT json FROM fyrqo_translations WHERE id = ?',
        [key],
      )
      return row ? JSON.parse(row.json) : null
    },
    async set(key: string, value: unknown) {
      await db.run('INSERT OR REPLACE INTO fyrqo_translations (id, json) VALUES (?, ?)', [
        key,
        JSON.stringify(value),
      ])
    },
  }
}

/** Open a local translation queue on first use. SQLite transactions serialize separate CLI and server processes. */
export function fileTranslationStore(
  path: string,
  options: Omit<Parameters<typeof translationStore>[0], 'kv' | 'lock'>,
): Required<TranslationStore> {
  const db = sqlite(path)
  let started: Promise<unknown> | undefined
  const ready = () =>
    (started ??= db.run(
      'CREATE TABLE IF NOT EXISTS fyrqo_translations (id TEXT PRIMARY KEY, json TEXT NOT NULL)',
    ))
  const kv = storage(db)
  return translationStore({
    ...options,
    kv: {
      async get(key) {
        await ready()
        return kv.get(key)
      },
      set: kv.set,
    },
    async lock(_key, work) {
      await ready()
      if (!db.transaction) throw new Error('Translation queues need transactional storage')
      return db.transaction((tx) => work(storage(tx)))
    },
  })
}
