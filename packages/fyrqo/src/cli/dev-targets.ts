/** `fyrqo dev` says what would stay JavaScript on the compiled targets (RFC 0049). */
import { constants, setPriority } from 'node:os'
import { join } from 'node:path'
import { DEV_TARGETS_DELAY, DEV_TARGETS as TARGETS } from '#config/defaults-services'
import { colour } from './colour.ts'
import type { DevBundle } from './duo-build.ts'
import type { CheckedTarget, TargetNotes } from './target-check.ts'

const NAMES: Readonly<Record<CheckedTarget, string>> = { duoryn: 'Duoryn', rust: 'Rust' }

/** What the line with the answer of `target-check.ts` begins with, which this process does not load. */
export const NOTES_MARK = 'fyrqo-target-notes:'

/** What a line says without its place, which each edit above it moves. */
const saying = (line: string): string => line.replace(/\bline \d+|:\d+(?=[ :])/g, '')

/** The lines of `now` that say something which none of `before` said. */
export function newNotes(before: readonly string[], now: readonly string[]): string[] {
  const known = new Set(before.map(saying))
  return now.filter((line) => !known.has(saying(line)))
}

/** The lines that say what is new since the notes `before`. The first time it is only how much there is. */
export function targetLines(before: TargetNotes | undefined, now: TargetNotes): string[] {
  const lines: string[] = []
  const counts: string[] = []
  for (const target of TARGETS) {
    const [last, found] = [before?.[target], now[target]]
    if (!found) continue
    if ('unknown' in found) {
      if (!last || !('unknown' in last))
        lines.push(`not checked for ${NAMES[target]}: ${found.unknown}`)
      continue
    }
    const { stays } = found
    if (!last || !('stays' in last)) {
      if (stays.length) counts.push(`${stays.length} on ${NAMES[target]}`)
      continue
    }
    for (const line of newNotes(last.stays, stays))
      lines.push(`stays JavaScript on ${NAMES[target]}: ${line}`)
  }
  if (counts.length)
    lines.push(`stays JavaScript: ${counts.join(', ')} (\`fyrqo check --targets\` lists them)`)
  return lines
}

/** All of it, for `fyrqo check --targets`. `name`: of the app, when the project has several. */
export function allNotes(name: string, notes: TargetNotes): string[] {
  const of = name && `${name}, `
  return TARGETS.flatMap((target) => {
    const found = notes[target]
    if (!found) return []
    if ('unknown' in found) return [`${of}${NAMES[target]}: not checked. ${found.unknown}`]
    if (!found.stays.length) return [`${of}${NAMES[target]}: all of the app compiles`]
    return [
      `${of}${NAMES[target]}: this stays JavaScript`,
      ...found.stays.map((line) => `  ${line}`),
    ]
  })
}

/** Checks the app after its builds, in a process with a low priority. The next build ends a check that still runs. */
export class TargetWatch {
  private last: TargetNotes | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private child: Bun.Subprocess<Buffer, 'pipe', 'ignore'> | undefined

  constructor(
    private readonly root: string,
    private readonly service: string | undefined,
    private readonly say: (line: string) => void,
  ) {}

  /** Checks a build for `targets` soon. */
  look(bundle: DevBundle, targets: readonly CheckedTarget[]): void {
    this.stop()
    if (!targets.length) return
    this.timer = setTimeout(() => {
      this.check(bundle, targets).catch(() => {
        // The next build asks again.
      })
    }, DEV_TARGETS_DELAY)
  }

  stop(): void {
    clearTimeout(this.timer)
    this.child?.kill()
    this.child = undefined
  }

  private async check(bundle: DevBundle, targets: readonly CheckedTarget[]): Promise<void> {
    const file = join(import.meta.dir, 'target-check.ts')
    const child = Bun.spawn([process.execPath, file, this.root, this.service ?? '', ...targets], {
      cwd: this.root,
      env: process.env,
      stdin: Buffer.from(JSON.stringify(bundle)),
      stdout: 'pipe',
      stderr: 'ignore',
    })
    this.child = child
    try {
      setPriority(child.pid, constants.priority.PRIORITY_LOW)
    } catch {
      // It has ended, or the system lets nobody change it.
    }
    const text = await new Response(child.stdout).text()
    if (this.child !== child) return
    this.child = undefined
    const line = text.split('\n').find((one) => one.startsWith(NOTES_MARK))
    if (!line) return
    this.tell(JSON.parse(line.slice(NOTES_MARK.length)))
  }

  /** Says what is new in `now`, which may be of some targets only. */
  tell(now: TargetNotes): void {
    for (const note of targetLines(this.last, now)) this.say(colour('yellow', note))
    this.last = { ...this.last, ...now }
  }
}
