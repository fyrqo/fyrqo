import type { ResolvedConfig } from '../config.ts'
import type { AppMessage } from './index.ts'

/** Coalesce source changes, revisit the latest catalog once and abort active work on config changes. */
export function developmentDrafts(warn: (message: string) => void) {
  /** Messages that no answer fitted: a save must not pay for them again. A changed text is another message. */
  const refused = new Set<string>()
  const id = (locale: string, m: AppMessage) => JSON.stringify([locale, m.key, m.plural])
  let controller: AbortController | undefined
  let pending: ResolvedConfig | undefined
  let task: Promise<void> | undefined
  async function run(signal: AbortSignal) {
    const { drafts, Refusal } = await import('./drafts.ts')
    const { extractProject, needs } = await import('./index.ts')
    while (pending && !signal.aborted) {
      const config = pending
      pending = undefined
      const i = config.i18n
      if (!i?.ai?.dev) return
      const { messages } = await extractProject(config, i)
      for (const locale of i.locales) {
        if (signal.aborted) return
        if (
          i.authored.includes(locale) ||
          locale === i.pseudo ||
          !messages.some((m) => needs(i, m, locale))
        )
          continue
        try {
          await drafts(config, i, ['translate', '--locale', locale, '--watch'], () => {}, {
            signal,
            messages,
            skip: (m) => refused.has(id(locale, m)),
          })
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof Refusal) {
            for (const { message } of error.refused) refused.add(id(locale, message))
            warn(error.message.replace('[fyrqo] ', ''))
          } else
            warn(
              `Translation drafts paused for ${locale}. Run fyrqo i18n translate --locale ${locale} --dry-run to check the catalog.`,
            )
        }
      }
    }
  }
  return {
    start(config: ResolvedConfig) {
      if (!config.i18n?.ai?.dev) return
      pending = config
      if (!task) {
        controller = new AbortController()
        const active = controller
        task = run(controller.signal)
          .catch(() => {
            if (!active.signal.aborted)
              warn('Translation drafts paused. Check the catalog with fyrqo i18n status.')
          })
          .finally(() => {
            if (controller === active) task = undefined
          })
      }
      return task
    },
    cancel() {
      pending = undefined
      controller?.abort()
      task = undefined
      refused.clear()
    },
  }
}
