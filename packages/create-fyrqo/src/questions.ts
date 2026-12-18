import { argumentsOf, flag, hasApi, hosts, kinds, layouts, supports } from './options.ts'
import { EXTRAS, SCHEMAS, STARTER_API_DIR, TYPE_SOURCES } from './versions.ts'

export type Ask = (question: string) => Promise<string>

async function choose<T extends string>(ask: Ask, title: string, choices: readonly T[]) {
  const lines = choices.map((item, i) => `  ${i + 1}. ${item}`).join('\n')
  const answer = (await ask(`${title}\n${lines}\n> `)).trim()
  const option = answer
    ? (choices.find((s) => s === answer) ?? choices[Number(answer) - 1])
    : choices[0]
  if (!option) throw new Error(`Choose one of ${choices.join(', ')}`)
  return option
}

async function shape(args: string[], ask: Ask) {
  const selected = flag(args, 'kind')
  const kind =
    kinds.find((k) => k === selected) ??
    (flag(args, 'adapter') === 'static'
      ? 'static'
      : await choose(ask, 'What are you building?', kinds))
  if (!selected) args.push('--kind', kind)
  if (!flag(args, 'layout'))
    args.push(
      '--layout',
      await choose(
        ask,
        'Project layout',
        layouts.filter((l) => l !== 'services' || hasApi(kind)),
      ),
    )
  if (hasApi(kind)) {
    const schema = flag(args, 'schema')
    const types =
      flag(args, 'types') ??
      (schema === 'none'
        ? 'none'
        : await choose(
            ask,
            'Where do the types live?',
            TYPE_SOURCES.filter((t) => t !== 'none' || !schema),
          ))
    if (!flag(args, 'types')) args.push('--types', types)
    if (!schema && types !== 'none')
      args.push(
        '--schema',
        await choose(
          ask,
          'Schema library',
          SCHEMAS.filter((s) => s !== 'none'),
        ),
      )
    if (!flag(args, 'api-dir')) {
      const folder = flag(args, 'layout') === 'services' ? 'none' : STARTER_API_DIR
      args.push(
        '--api-dir',
        (await ask(`API directory (${folder} by default, none for the root): `)).trim() || folder,
      )
    }
  }
  return kind
}

/** Unspecified answers are asked only on a terminal. A flag wins over any preset value. */
export async function askMissing(
  args: string[],
  ask: Ask,
  templates: Record<string, string> = {},
  existing = false,
) {
  const supplied = argumentsOf(args)
  const out = [...args]
  if (typeof supplied === 'string') return out
  if (!supplied.name) out.unshift((await ask('Project name (fyrqo-app): ')).trim() || 'fyrqo-app')
  if (flag(args, 'template')) return out
  const names = Object.keys(templates)
  if (names.length && !args.some((arg) => arg.startsWith('--'))) {
    const selected = await choose(ask, 'Project template', ['built-in', ...names])
    const path = templates[selected]
    if (selected !== 'built-in' && path) return [...out, '--template', path]
  }
  // Keep the old backend/adapter-only prompt for scripts which already select a target.
  const full = !!flag(args, 'kind') || !(flag(args, 'backend') || flag(args, 'adapter'))
  const kind = full ? await shape(out, ask) : undefined
  const backend =
    flag(out, 'backend') ??
    (kind === 'static'
      ? 'ts'
      : flag(out, 'adapter') === 'rust'
        ? 'rust'
        : await choose(ask, 'Server code in', ['ts', 'rust']))
  if (!flag(out, 'backend')) out.push('--backend', backend)
  const options = hosts(kind, backend)
  if (backend === 'rust') options.sort((a, b) => Number(b === 'rust') - Number(a === 'rust'))
  if (!flag(out, 'adapter'))
    out.push(
      '--adapter',
      options.length === 1 && options[0] ? options[0] : await choose(ask, 'Deploy to', options),
    )
  const host = options.find((s) => s === flag(out, 'adapter'))
  if (full && host && !flag(args, 'with')) {
    const allowed = EXTRAS.filter((extra) => supports(kind, host, extra))
    const list = (
      await ask(`Extras (comma-separated, empty skips): ${allowed.join(', ')}\n> `)
    ).trim()
    if (list) out.push('--with', list)
  }
  if (!flag(args, 'include') && !flag(args, 'exclude')) {
    const which = await choose(ask, 'Which routes does this app serve?', [
      'all',
      'include',
      'exclude',
    ])
    if (which !== 'all') {
      const list = (await ask('Paths, comma-separated: ')).trim()
      if (list) out.push(`--${which}`, list)
    }
  }
  if (full && !existing) {
    for (const [option, title] of [
      ['--no-git', 'Set up Git?'],
      ['--no-install', 'Install dependencies?'],
    ] as const)
      if (!out.includes(option) && /^n(o)?$/i.test((await ask(`${title} [Y/n] `)).trim()))
        out.push(option)
  }
  return out
}
