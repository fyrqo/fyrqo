/** Defaults of the translation server (`fyrqo translator`; RFC 0059). */

export const TRANSLATOR_PORT = 8790
/** Mozilla's list of its models, with their addresses and hashes. */
export const TRANSLATOR_MODELS =
  'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json'
/** The engine that runs them, and the SHA-512 npm has for it. */
export const TRANSLATOR_ENGINE =
  'https://registry.npmjs.org/@browsermt/bergamot-translator/-/bergamot-translator-0.4.9.tgz'
export const TRANSLATOR_ENGINE_HASH =
  'bNuuCwM/JnsIYQCKXcYKFT4Qc5vLMoB8Nbvz8ReIgs7xzebK8Sa+R8iEK8mLvNBe/WaZ6zrPaUQilLsRT/ea8Q=='
/**
 * Models one worker has: two, as many as a pair of languages without English needs. The engine gives no memory back, so a
 * worker that needs another one is replaced.
 */
export const TRANSLATOR_MODELS_LOADED = 2
/** Bytes a worker with its models takes at most, measured with Mozilla's largest ones. */
export const TRANSLATOR_WORKER_MEMORY = 850_000_000
/** Milliseconds a worker stays with its languages at least, while it has work and others wait for a worker. */
export const TRANSLATOR_PATIENCE = 2000
/** Characters a worker gets at once: its memory grows with them, and others wait for it. */
export const TRANSLATOR_TASK_CHARACTERS = 300
/** Bytes of one request, and characters that may wait in all: then the server says so (503). */
export const TRANSLATOR_BODY = 1_048_576
export const TRANSLATOR_WAITING = 2_000_000
/** Translations kept in memory, for texts that stand on many pages. */
export const TRANSLATOR_KEPT = 50_000
