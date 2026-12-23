import { For } from 'fyrqo'
import { locale, locales, setLocale } from 'fyrqo/i18n'

/** Switches language in place: the page and the islands' text change in one frame. */
export function LanguagePicker() {
  return (
    // Without it the browser would choose the old entry again after Back, and switch the language with it.
    <form autocomplete="off">
      <select
        aria-label="Language"
        onChange={(e) => setLocale((e.currentTarget as HTMLSelectElement).value)}
      >
        <For each={locales}>
          {(l) => (
            <option value={l.code} selected={l.code === locale()} translate="no">
              {l.name}
            </option>
          )}
        </For>
      </select>
    </form>
  )
}
