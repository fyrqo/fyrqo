/** An app with reader preferences, for `e2e/duoryn-preferences.test.ts`. */

const LOCALES = "i18n: { source: 'en', locales: ['en', 'fr'], routing: 'prefix-except-source' }"

export const PREFERENCE_APPS: Readonly<Record<string, string>> = {
  'one language': "app: { lang: 'de' }",
  'its own cookie': "preferences: { cookie: 'mine' }",
  languages: LOCALES,
}

/** The files of the app. */
export const PREFERENCE_FILES: Readonly<Record<string, string>> = {
  'src/prefs.ts': `import { preference } from 'fyrqo/store'
export const textSize = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
export const look = preference('look', { values: ['a&b', 'c d'], default: 'a&b', attribute: 'data-look' })
`,
  'src/components/Size.tsx': `import { signal } from 'fyrqo'
import { look, textSize } from '../prefs.ts'
export function Size({ label }: { label: string }) {
  const count = signal(1)
  return (
    <button aria-pressed={textSize.value === 'large'} class={textSize.value}
      onClick={() => { textSize.value = textSize.value === 'large' ? 'normal' : 'large'; count.value++ }}>
      {label} {textSize.value} {count.value} {look.value === 'c d' && <b>other</b>}
    </button>
  )
}
`,
  'src/components/Note.tsx': `import { textSize } from '../prefs.ts'
export const Note = ({ rows }: { rows: string[] }) => <ul>{rows.map((row) => <li class={textSize.value}>{row}</li>)}</ul>
`,
  'src/routes/+page.tsx': `import { look } from '../prefs.ts'
import { Note } from '../components/Note.tsx'
export default () => <main title={look.value}><h1>Shop</h1><Note rows={['a', 'b']} /></main>
`,
  'src/routes/live/+page.tsx': `import { Size } from '../../components/Size.tsx'
export default () => <Size client:load label="size" />
`,
  'src/routes/still/+page.tsx': `export const prerender = true
export default () => <p>still</p>
`,
  'src/routes/api/size/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = () => json({ ok: true })
`,
}

/** A page that reads one before anything is drawn: there it is the default, in the JavaScript. */
export const EARLY_FILE: Readonly<Record<string, string>> = {
  'src/routes/early/+page.tsx': `import type { PageProps } from 'fyrqo'
import { textSize } from '../../prefs.ts'
export const loader = () => ({ size: textSize.value })
export default ({ data }: PageProps<'/early'>) => <p>{data.size} {textSize.value}</p>
`,
}

const saved = (all: Record<string, string>): string =>
  encodeURIComponent(new URLSearchParams(all).toString())

/** Cookies of readers, without the name of the cookie. */
export const SAVED: Readonly<Record<string, string>> = {
  none: '',
  one: saved({ textSize: 'large' }),
  both: saved({ textSize: 'large', look: 'c d' }),
  other: saved({ textSize: 'huge', look: '' }),
  twice: saved({ look: 'c d' }) + encodeURIComponent('&look=x'),
  broken: '%E0%A4%A',
  plain: 'textSize=large&look=c+d',
}
