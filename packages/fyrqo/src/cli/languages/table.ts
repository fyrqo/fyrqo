/** The tables of the guide about a language, from its entry (`scripts/gen-languages.ts`). */
import { type Form, HOSTS, type Host, type Language } from './matrix.ts'
import { SYSTEMS, type System } from './systems.ts'

const CELLS: Record<Form, string> = {
  'in process': 'in the process of the server',
  inside: 'compiled into the server',
  program: 'a program beside the server',
  wasm: 'WebAssembly',
  beside: 'WebAssembly in the JavaScript beside the server',
}

const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
const no = (reason: string): string => `No: ${reason.replace(/\.$/, '')}.`
/** `the browser`, as the first word of a row. */
const rowOf = (name: string): string => upper(name.replace(/^(?:an?|the) /, ''))

/** What stands behind an entry: a note, and that nobody has tried it. */
const more = ({ tried, note }: { tried: boolean; note?: string }): string =>
  [...(note ? [note] : []), ...(tried ? [] : ['not tried yet'])].join('; ')

/** The systems on which a host can't run the functions, those with the same reason together. `inside`: that form it can. */
function not(except: Partial<Record<System, string>>, inside: boolean): string {
  const of = new Map<string, string[]>()
  for (const [system, reason] of Object.entries(except))
    of.set(reason, [...(of.get(reason) ?? []), `\`${system}\``])
  return [...of]
    .map(
      ([reason, all]) =>
        `. ${inside ? 'Only the first one on' : 'Not for'} ${all.join(' and ')}: ${reason}`,
    )
    .join('')
}

/** The table by host, and the one by system. */
export function languageTables({ hosts, systems }: Language): string {
  const names: Host[] = Object.keys(HOSTS).filter((name): name is Host => name in HOSTS)
  const byHost = names.map((host) => {
    const on = hosts[host]
    if ('none' in on) return `| ${rowOf(HOSTS[host])} | ${no(on.none)} |`
    const forms = on.forms.map((form) => CELLS[form]).join(', else ')
    const behind = more(on)
    const except = not(on.except ?? {}, on.forms[0] === 'inside')
    return `| ${rowOf(HOSTS[host])} | ${upper(forms)}${behind ? ` (${behind})` : ''}${except} |`
  })
  const bySystem = SYSTEMS.map((system) => {
    const on = systems[system]
    const cell = 'none' in on ? no(on.none) : on.tried ? 'Yes' : 'Not tried yet'
    const note = 'note' in on && on.note ? ` (${on.note})` : ''
    return `| \`${system}\` | ${cell}${note} |`
  })
  return [
    '| Host | How the functions run |\n| --- | --- |',
    ...byHost,
    '',
    '| System of the server | Native form |\n| --- | --- |',
    ...bySystem,
  ].join('\n')
}
