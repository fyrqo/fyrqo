/**
 * Where functions of other languages run (RFC 0046): for each language the form it takes on each host and system. This
 * is the only place that says it. The build, its errors, the line that names the choice and the guide's tables
 * (`scripts/gen-languages.ts`) read it, and none of them knows a language by name.
 */

import type { ResolvedConfig } from '../config.ts'
import type { LanguageBuild, LanguageUse, ProgramForms, ServerProgram } from './build.ts'
import type { System } from './systems.ts'

/** How a function of another language runs. */
export type Form =
  /** A part of the server's own process: an addon of a JavaScript runtime, or compiled into the program. */
  | 'in process'
  /** Rust source, made of its WebAssembly, that is compiled into the server's program. */
  | 'inside'
  /** A program of its own that the server starts, and calls over a local socket. */
  | 'program'
  /** WebAssembly, in the JavaScript that calls it. */
  | 'wasm'
  /** WebAssembly, in the JavaScript that Bun runs beside a compiled server. */
  | 'beside'

/** Forms that are made for one system. The others run on each. */
const NATIVE: Record<Form, boolean> = {
  'in process': true,
  inside: false,
  program: true,
  wasm: false,
  beside: false,
}

/** What a server runs on, by the adapter and the runtime (`hosts.ts`), as a sentence names it. */
export const HOSTS = {
  bun: 'Bun',
  node: 'Node',
  deno: 'Deno',
  rust: 'a Rust server',
  netlify: 'Netlify',
  lambda: 'AWS Lambda',
  cloudflare: 'Cloudflare',
  'cloudflare-rust': 'a Rust Worker on Cloudflare',
  vercel: 'Vercel',
  static: 'static pages',
  tauri: 'a Tauri app with its server code in Rust',
  /** An adapter that is not one of Fyrqo's. */
  other: 'a host of another adapter',
  edge: 'an edge host of another adapter',
  browser: 'the browser',
} as const

export type Host = keyof typeof HOSTS

/** Hosts for which no system can be named: they have none, or the build itself runs the functions. */
export const WITHOUT_SYSTEM: ReadonlySet<Host> = new Set<Host>([
  'cloudflare',
  'cloudflare-rust',
  'vercel',
  'static',
  'tauri',
  'edge',
  'browser',
])

/** What was found out about an entry. `tried`: a real build ran there and gave the right results. */
interface Known {
  tried: boolean
  note?: string
}

/** A language on a host. `none`: the reason why it does not run there. */
export type OnHost =
  | (Known & {
      /** The forms it can have, the best one first. */
      forms: readonly [Form, ...Form[]]
      /** Systems where the host can't run it, with the reason. What is a part of the server runs there too. */
      except?: Partial<Record<System, string>>
    })
  | { none: string }

/** A language's native forms on a system. */
export type OnSystem = Known | { none: string }

/** One language: all that the rest of Fyrqo knows of it. */
export interface Language {
  /** `Duoryn`, as messages name it. */
  name: string
  /** What its imports begin with: `duo:`. */
  scheme: string
  hosts: Record<Host, OnHost>
  systems: Record<System, OnSystem>
  /**
   * Why this machine can't make a native form for a system, or `undefined` when it can. No system: the server runs on
   * this machine, which has no name here.
   */
  lacks: (system: System | undefined, machine: System | undefined) => string | undefined
  /** Its part of a build. Loaded only there: it brings the compiler's side. */
  open: (use: LanguageUse) => Promise<LanguageBuild>
  /** Its program for a compiled server, which calls the functions itself. Loaded only there. */
  program?: (config: ResolvedConfig, forms: ProgramForms) => Promise<ServerProgram>
}

/** What a build is for. */
export interface Place {
  host: Host
  /** The system of the server. */
  system?: System | undefined
  /** The one of this machine. */
  machine?: System | undefined
  /** The host has this system, and nobody has asked for it: a build for this machine goes on, as it always did. */
  assumed?: boolean
}

/** The form that was chosen. */
export interface Choice {
  form: Form
  /** What a native form is made for. */
  system?: System | undefined
  /** Why it is not a better one. */
  why?: string
}

/** A language in a place where it can't run. */
export class NoForm extends Error {
  override name = 'NoForm'
}

/** Why a language has no native form for a place, or `undefined` when it has. */
function missing(
  language: Language,
  { system, machine }: Place,
  last: boolean,
): string | undefined {
  if (!system) return language.lacks(undefined, machine)
  const entry = language.systems[system]
  if ('none' in entry) return entry.none
  // What nobody has tried is taken only when there is nothing else.
  if (!entry.tried && !last) return `${language.name} is not tried on ${system} yet`
  return language.lacks(system, machine)
}

/** Why a server in this language can't run in a place, or `undefined` when it can: it takes a native form there. */
export const leads = (language: Language, place: Place): string | undefined =>
  missing(language, place, true)

/**
 * The form of a language for a place. It throws `NoForm` with the reason when there is none. `without`: a form that can't
 * be used, because a function needs more than it has.
 */
export function choose(language: Language, place: Place, without?: Form): Choice {
  const { host, system } = place
  const on = language.hosts[host]
  if ('none' in on) throw new NoForm(on.none)
  const not = system && on.except?.[system]
  const forms = on.forms.filter((form) => form !== without)
  if (forms.length === 0) throw new NoForm(`${HOSTS[host]} has no other form for it`)
  let why: string | undefined
  for (const [i, form] of forms.entries()) {
    if (not && form !== 'inside') throw new NoForm(not)
    const reason = NATIVE[form] ? missing(language, place, i === forms.length - 1) : undefined
    if (!reason) return { form, ...(NATIVE[form] ? { system } : {}), ...(why ? { why } : {}) }
    why ??= reason
  }
  if (place.assumed && system !== place.machine) {
    const here = choose(language, { host, system: place.machine, machine: place.machine }, without)
    return { ...here, ...(why ? { why } : {}) }
  }
  throw new NoForm(
    `${why}. Build on ${system ?? 'the kind of machine the server runs on'}, for example while its container image is made`,
  )
}

const SAID: Record<Form, string> = {
  'in process': 'in the process of the server',
  inside: 'compiled into the server',
  program: 'program',
  wasm: 'WebAssembly',
  beside: 'WebAssembly beside the server',
}

/** The line of a build about one file: `prices.duo: program (linux-x64)`. */
export function choiceLine(file: string, { form, system, why }: Choice): string {
  const more = why ?? (NATIVE[form] ? system : undefined)
  return `${file}: ${SAID[form]}${more ? ` (${more})` : ''}`
}
