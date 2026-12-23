import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isRecord } from '#config/guards'
import type { Change, Control, Slot } from './engine.ts'

/** The operator pre-provisions both slot names. Project settings cannot supply commands. */
export function runtimeCommands(value: unknown) {
  if (!isRecord(value)) throw new Error('Invalid runtime profile')
  const { provider, blue, green, namespace, replicas } = value
  function name(input: unknown): string {
    if (typeof input !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,62}$/.test(input))
      throw new Error('Invalid runtime identifier')
    return input
  }
  const slots = { blue: name(blue), green: name(green) }
  if (slots.blue === slots.green) throw new Error('Deployment slots cannot be the same unit')
  if (provider === 'docker' || provider === 'podman') {
    return (slot: Slot, start: boolean, timeout: number) => {
      // Unasked, they end a container after ten seconds. A little sooner than `timeout`, so that the command answers.
      const seconds = String(Math.max(1, Math.floor(timeout / 1000) - 1))
      const args = start ? ['start', slots[slot]] : ['stop', '-t', seconds, slots[slot]]
      return { file: provider, args }
    }
  }
  if (provider === 'systemd') {
    return (slot: Slot, start: boolean) => ({
      file: 'systemctl',
      args: ['--user', start ? 'start' : 'stop', `${slots[slot]}.service`],
    })
  }
  if (provider === 'kubernetes') {
    const ns = name(namespace)
    if (typeof replicas !== 'number' || !Number.isSafeInteger(replicas) || replicas < 1)
      throw new Error('Set a positive number of replicas')
    return (slot: Slot, start: boolean) => ({
      file: 'kubectl',
      args: [
        '--namespace',
        ns,
        'scale',
        `deployment/${slots[slot]}`,
        `--replicas=${String(start ? replicas : 0)}`,
      ],
    })
  }
  throw new Error('Expected systemd, docker, podman or kubernetes')
}

const run = promisify(execFile)

/** Starts or stops the unit of a slot, in `timeout` milliseconds. */
export type SwitchUnit = (slot: Slot, start: boolean, timeout: number) => Promise<void>

/** The units that `runtime.json` names. `undefined` without it: the operator starts and stops the slots. */
export function managedUnits(dir: string): SwitchUnit | undefined {
  const path = join(dir, 'runtime.json')
  if (!existsSync(path)) return undefined
  const file = lstatSync(path)
  if (!file.isFile() || (file.mode & 0o022) !== 0) throw new Error('Unsafe runtime profile')
  const command = runtimeCommands(JSON.parse(readFileSync(path, 'utf8')))
  return async (slot, start, timeout) => {
    const unit = command(slot, start, timeout)
    try {
      await run(unit.file, unit.args, {
        cwd: dir,
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 65536,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        },
      })
    } catch {
      throw new Error(`Could not ${start ? 'start' : 'stop'} ${slot} via ${unit.file}`)
    }
  }
}

/** What a unit has for its stop: what the app's own server may take, and the time of any phase. */
export const stopLimit = ({ stopTimeout, timeout }: Change): number => stopTimeout + timeout

/** Launch only the prepared slot. The driver owns attestation, health and durable state. */
export function managedRuntime(switchUnit: SwitchUnit | undefined, control: Control): Control {
  if (!switchUnit) return control
  return async (action, change) => {
    // Protected targets need an attestation-aware launcher inside the trusted boundary.
    if (change.isolation !== 'standard')
      throw new Error(
        'Confidential workloads require a dedicated control provider without runtime.json',
      )
    if (action === 'warm') await switchUnit(change.to, true, change.timeout)
    const result = await control(action, change)
    // Behind the built-in proxy it has stopped already (`hostDriver`).
    if (action === 'drain' && result.idle === true && !change.proxy)
      await switchUnit(change.from, false, stopLimit(change))
    if (action === 'abort' && result.staged === true)
      await switchUnit(change.to, false, stopLimit(change))
    return result
  }
}
