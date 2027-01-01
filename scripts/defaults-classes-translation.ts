/** How an app changes the defaults of translation: catalogs, live pages, their server and agents (`defaults-classes.ts`). */
import { type DefaultClass, fixed, option } from './defaults-class.ts'

export const TRANSLATION: Record<string, DefaultClass> = {
  I18N_MIN_COVERAGE: option('`fyrqo i18n check --min <percent>`'),
  I18N_DYNAMIC_BYTES: option(
    '`translate(text, { maxBytes })` bounds a single explicit dynamic translation.',
  ),
  I18N_LEASE_MS: option(
    '`translationStore({ leaseMs })` and `fileTranslationStore(path, { leaseMs })`.',
  ),
  I18N_EDIT_BYTES: fixed(
    'The loopback dev editor accepts one bounded URL-encoded message per form. Larger edits use the catalog file.',
  ),
  I18N_RETRY_DELAY_MS: fixed(
    'Initial pause between translation provider requests. Configure retries on i18n.ai.',
  ),
  I18N_RETRY_MAX_MS: fixed(
    'Upper bound on the exponential pause between translation provider requests.',
  ),
  I18N_FUZZY_PAIRS: fixed(
    'Caps candidate pairs during optional fuzzy matching of changed catalog text.',
  ),
  I18N_FUZZY_CELLS: fixed(
    'Caps edit-distance work during optional fuzzy matching of changed catalog text.',
  ),
  I18N_REPORTS: fixed(
    'Bounds what texts without a catalog entry can write into the log of dev and prerendering, each once.',
  ),
  I18N_PO_WIDTH: fixed(
    "The width gettext's own tools wrap at, so catalogs don't change when they rewrite them.",
  ),
  I18N_RTL: fixed(
    'A list of facts (languages written right to left) for runtimes without `Intl.Locale#getTextInfo`.',
  ),
  I18N_UNLOCALIZED: fixed(
    "Fyrqo's reserved protocol routes keep their URLs in every locale. The build detects endpoint folders and `i18n.unlocalized` adds application prefixes (RFC 0019).",
  ),
  I18N_MARK_MATCH: fixed(
    'How sure the place of a link in a translated sentence has to be. Below it, the pieces beside the link are translated by themselves, so no link is lost.',
  ),
  I18N_LIVE_MESSAGES: fixed(
    'What one request to a translator holds: a page with more texts makes several.',
  ),
  I18N_LIVE_BYTES: fixed(
    'What one request to a translator holds: a page with more text makes several.',
  ),
  I18N_LIVE_LEASE: fixed(
    'Frees a page whose translation ended with its host. What was kept until then stays.',
  ),
  I18N_LIVE_RETRY: fixed(
    'The first pause after a failure of the translator, in which readers get the original.',
  ),
  I18N_LIVE_RETRY_MAX: fixed('Upper bound on the growing pause after failures of the translator.'),
  I18N_LIVE_FAILURES: fixed('How long failures count for the length of the pause.'),
  I18N_LIVE_SAVE_MS: fixed('How much work on a long page is lost at most when its host ends it.'),
  I18N_LIVE_EARLIER: fixed(
    'How long the translations of an earlier version of a page stay in the store.',
  ),
  I18N_MOZILLA_URL: option('`mozilla({ url })`.'),
  I18N_MOZILLA_KEY: option('`mozilla({ key })`.'),
  I18N_LIBRE_URL: option('`libreTranslate({ url })`.'),
  I18N_LIBRE_KEY: option('`libreTranslate({ key })`.'),
  TRANSLATOR_PORT: option('`fyrqo translator --port`'),
  TRANSLATOR_MODELS: fixed(
    "Where Mozilla publishes its models. Each file is checked against that list's hash.",
  ),
  TRANSLATOR_ENGINE: fixed('The one version of the engine this release was tested with.'),
  TRANSLATOR_ENGINE_HASH: fixed('The hash of that version: another file is refused.'),
  TRANSLATOR_MODELS_LOADED: fixed(
    'Bounds the memory of a worker. One that needs another model is replaced.',
  ),
  TRANSLATOR_WORKER_MEMORY: option('`fyrqo translator --workers`'),
  TRANSLATOR_PATIENCE: fixed(
    'How often a worker changes its languages at most, as loading a model takes as long as many texts.',
  ),
  TRANSLATOR_TASK_CHARACTERS: fixed(
    'The share of a page one worker takes at once, which bounds its memory.',
  ),
  TRANSLATOR_BODY: fixed('Bounds one request. `livePages` sends far less at once.'),
  TRANSLATOR_WAITING: fixed('Bounds the texts that wait in all: beyond it the server answers 503.'),
  TRANSLATOR_KEPT: fixed('Bounds the translations in memory. The app keeps its own in `ctx.kv`.'),
  I18N_AGENT_TIMEOUT_MS: option('`i18n.ai.timeoutMs`'),
}
