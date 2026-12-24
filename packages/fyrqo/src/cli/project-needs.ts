import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { SRC_DIR, TSCONFIG, WORK_DIR } from '#config/defaults'
import { record } from '#config/guards'
import type { Finding } from './doctor.ts'
import { compilerOptions, parseJsonc, strictOptions, type TypeScriptOptions } from './sources.ts'

const read = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '')

/** Whether the rules of a `.gitignore` leave a path below its folder out. The last one that matches decides. */
export function ignored(path: string, rules: string, dir = false): boolean {
  let skip = false
  for (const raw of rules.split(/\r?\n/)) {
    const rule = raw.trimEnd()
    if (!rule || rule.startsWith('#') || (rule.endsWith('/') && !dir)) continue
    const pattern = rule.replace(/^!?\/?/, '').replace(/\/$/, '')
    const glob = new Bun.Glob(pattern)
    // Without a slash in it, a rule is for every folder below.
    const deep = !/^!?\/|\/./.test(rule)
    if (glob.match(path) || (deep && glob.match(basename(path)))) skip = !rule.startsWith('!')
  }
  return skip
}

/** Whether git would commit a folder: no `.gitignore` between it and the top of the repository names it. */
function committed(folder: string, root: string): boolean {
  let rules = false
  for (let dir = root; ; dir = dirname(dir)) {
    const text = read(join(dir, '.gitignore'))
    const path = relative(dir, folder)
    // `.fyrqo/*` names what is in the folder.
    if (ignored(path, text, true) || ignored(`${path}/types`, text, true)) return false
    rules ||= text !== ''
    if (existsSync(join(dir, '.git'))) return true
    if (dir === dirname(dir)) return rules
  }
}

/** The options of the pages' types and imports that are not set. */
function pageOptions(options: Record<string, unknown>, srcDir: string): string[] {
  const sources = existsSync(srcDir)
    ? [...new Bun.Glob('**/*.{ts,tsx}').scanSync({ cwd: srcDir, absolute: true })]
    : []
  const out: string[] = []
  if (options.jsxImportSource !== 'fyrqo' && sources.some((file) => file.endsWith('.tsx')))
    out.push('"jsx": "preserve"', '"jsxImportSource": "fyrqo"')
  if (
    !options.allowImportingTsExtensions &&
    !options.rewriteRelativeImportExtensions &&
    sources.some((file) => /\bfrom ['"]\.[^'"\n]*\.tsx?['"]/.test(read(file)))
  )
    out.push(
      '"allowImportingTsExtensions": true',
      ...(options.noEmit || options.emitDeclarationOnly ? [] : ['"noEmit": true']),
    )
  return out
}

/** What a `tsconfig.json` lacks: without the strict options Fyrqo builds nothing, without the others the types are wrong. */
function missingOptions(file: string, srcDir: string, checks?: TypeScriptOptions) {
  try {
    const options = compilerOptions(file)
    const strict = strictOptions(options, checks).map((name) => `"${name}": true`)
    return { strict, others: pageOptions(options, srcDir) }
  } catch {
    // It extends a preset that is not installed yet, so what is set is not known.
    return { strict: [], others: [] }
  }
}

/**
 * What Fyrqo needs in the files that a project can have from before: `package.json`, `tsconfig.json` and `.gitignore`.
 * `fyrqo init` keeps them and names what is missing, and `fyrqo doctor` finds the same.
 */
export function projectNeeds(
  root: string,
  app: { srcDir: string; workDir: string; typescript?: TypeScriptOptions } = {
    srcDir: join(root, SRC_DIR),
    workDir: join(root, WORK_DIR),
  },
): Finding[] {
  const out: Finding[] = []
  const warn = (message: string, fix: string): void => {
    out.push({ level: 'warning', message, fix })
  }

  const pkg = read(join(root, 'package.json'))
  const scripts = record(record(pkg && parseJsonc(pkg))?.scripts)
  if (scripts && !Object.values(scripts).some((script) => /\bfyrqo\b/.test(String(script))))
    warn(
      'no script in package.json runs fyrqo',
      'set "dev": "fyrqo dev", "build": "fyrqo build" and "preview": "fyrqo preview" in "scripts"',
    )

  const file = join(root, app.typescript?.tsconfig ?? TSCONFIG)
  const name = relative(root, file)
  const work = relative(root, app.workDir)
  const tsconfig = read(file)
  if (tsconfig) {
    const { strict, others } = missingOptions(file, app.srcDir, app.typescript)
    if (strict.length + others.length)
      out.push({
        level: strict.length ? 'error' : 'warning',
        message: `${name} lacks compiler options that Fyrqo needs`,
        fix: `set ${[...strict, ...others].join(', ')} in "compilerOptions"`,
      })
    if (!tsconfig.includes(work))
      warn(
        `${name} does not include ${work}/types, so routes, env and locales are untyped`,
        `add "${work}/types/**/*.d.ts" to "include" in ${name}`,
      )
  }

  if (!work.startsWith('..') && committed(app.workDir, root))
    warn(
      `${work} is not in .gitignore: git would take what Fyrqo generates`,
      `add ${work} to .gitignore`,
    )
  return out
}

/** A finding as the terminal shows it. */
export const findingText = (f: Finding): string =>
  `${f.level === 'error' ? '✗' : '!'} ${f.message}\n    fix: ${f.fix}`
