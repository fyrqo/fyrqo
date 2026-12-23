import type { HeadData } from 'fyrqo'
import { formatLocale, localeRoute, localesFor, message, plural, resolveMessage } from 'fyrqo/i18n'
import { content } from '../../content.ts'

const labels = [{ title: /* @i18n */ 'Team network' }] as const

const availability = message('Available now')
const harbour = 'Ålesund'
export const head: HeadData = { title: 'About us' }

export default function About() {
  return (
    <>
      <h1 data-languages={localesFor('/about').length}>About us</h1>
      <p>{labels[0].title}</p>
      <p>{content}</p>
      <p data-route={localeRoute('/fr/about?tab=1#team').id} data-format={formatLocale()}>
        {resolveMessage(availability)}
      </p>
      {/* @i18n-note: "Fyrqo" is the product name. */}
      <p>
        We build <span translate="no">Fyrqo</span> in the open.
      </p>
      <p>
        {plural(3, {
          one: `# office near ${harbour} (<5 km)`,
          other: `# offices near ${harbour} (<5 km)`,
        })}
      </p>
      {/* @i18n-context: navigation */}
      <a href="/">Home</a>
      <form method="post" action="/about">
        <input type="submit" value="Send" />
      </form>
    </>
  )
}

export function action() {
  return { sent: true }
}
