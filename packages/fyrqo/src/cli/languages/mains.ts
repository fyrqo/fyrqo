/**
 * Which language the server itself can be in, and how the others run with it, for each place (RFC 0046). The guide's
 * table is made of it (`scripts/gen-languages.ts`), from the same entries that the build reads.
 */
import type { Runtime } from '../config.ts'
import { choose, type Form, type Host, type Language, leads } from './matrix.ts'
import { isWindows, type System } from './systems.ts'

/** A place, and the host that each runtime has there. One that is left out has none. */
interface Row {
  name: string
  hosts: Partial<Record<Runtime, Host>>
  /** The systems of the server that it stands for. */
  systems?: readonly System[]
}

const OWN: Row['hosts'] = { ts: 'bun', rust: 'rust', duoryn: 'bun' }

const ROWS: readonly Row[] = [
  { name: 'Linux, x86-64', hosts: OWN, systems: ['linux-x64', 'linux-x64-musl'] },
  { name: 'Linux, ARM64', hosts: OWN, systems: ['linux-arm64', 'linux-arm64-musl'] },
  { name: 'macOS', hosts: OWN, systems: ['macos-x64', 'macos-arm64'] },
  { name: 'Windows', hosts: OWN, systems: ['windows-x64', 'windows-arm64'] },
  { name: 'Cloudflare', hosts: { ts: 'cloudflare', rust: 'cloudflare-rust' } },
  { name: 'Vercel', hosts: { ts: 'vercel' } },
  { name: 'Netlify', hosts: { ts: 'netlify' } },
  { name: 'AWS Lambda', hosts: { ts: 'lambda' } },
  { name: 'A desktop or mobile app (Tauri)', hosts: { rust: 'tauri' } },
]

const HOW: Record<Form, string> = {
  'in process': 'in its process',
  inside: 'compiled into it',
  program: 'as a program beside it',
  wasm: 'as WebAssembly',
  beside: 'as WebAssembly beside it',
}

/** What runs the code that stays JavaScript with a server of this runtime. */
function script(runtime: Runtime, host: Host, system: System | undefined): string[] {
  if (runtime === 'duoryn') return ['the rest of the app in Bun, or in Rust, beside it']
  return runtime === 'rust' && host === 'rust' && !isWindows(system)
    ? ['Bun beside it for code that stays JavaScript']
    : []
}

/** Yes and how the others run with it, or no and why. */
function cell(
  languages: readonly Language[],
  runtime: Runtime,
  { name, hosts, systems }: Row,
  system: System | undefined,
): string {
  const host = hosts[runtime]
  if (!host) return 'No'
  const place = { host, system, machine: system }
  const main = languages.find((language) => language.name.toLowerCase() === runtime)
  const why = main && systems ? leads(main, place) : undefined
  if (why) return `No: ${system ? why.replace(system, name) : why}`
  const others = languages.flatMap((language) =>
    // The program of a server in Duoryn has the `.duo` files too, and what is behind it has the crates.
    language === main || runtime === 'duoryn'
      ? []
      : [`${language.name} ${HOW[choose(language, place).form]}`],
  )
  const [first, ...more] = [...others, ...script(runtime, host, system)]
  return first
    ? `Yes. ${[first.charAt(0).toUpperCase() + first.slice(1), ...more].join(', ')}`
    : 'Yes'
}

/** The table: a row for each place, a column for each runtime. */
export function mainsTable(languages: readonly Language[]): string {
  const lines = ROWS.map((row) => {
    const cells = (['ts', 'rust', 'duoryn'] as const).map((runtime) => {
      const systems: readonly (System | undefined)[] = row.systems ?? [undefined]
      const all = new Set(systems.map((system) => cell(languages, runtime, row, system)))
      const [only = 'No', ...others] = all
      if (others.length > 0)
        throw new Error(`${row.name} has two answers for ${runtime}: ${[...all]}`)
      return only
    })
    return `| ${[row.name, ...cells].join(' | ')} |`
  })
  return [
    '| The server runs on | JavaScript is main (`ts`) | Rust is main (`rust`) | Duoryn is main (`duoryn`) |',
    '| --- | --- | --- | --- |',
    ...lines,
  ].join('\n')
}
