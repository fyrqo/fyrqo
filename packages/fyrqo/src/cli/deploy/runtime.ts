import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isRecord } from '#config/guards'
import type { Control, Slot } from './engine.ts'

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
    return (slot: Slot, start: boolean) => ({
      file: provider,
      args: [start ? 'start' : 'stop', slots[slot]],
    })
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

/** Launch only the prepared slot. The driver owns attestation, health and durable state. */
export function managedRuntime(dir: string, control: Control): Control {
  const path = join(dir, 'runtime.json')
  if (!existsSync(path)) return control
  const file = lstatSync(path)
  if (!file.isFile() || (file.mode & 0o022) !== 0) throw new Error('Unsafe runtime profile')
  const command = runtimeCommands(JSON.parse(readFileSync(path, 'utf8')))
  async function switchUnit(slot: Slot, start: boolean, timeout: number) {
    const unit = command(slot, start)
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
  return async (action, change) => {
    // Protected targets need an attestation-aware launcher inside the trusted boundary.
    if (change.isolation !== 'standard')
      throw new Error(
        'Confidential workloads require a dedicated control provider without runtime.json',
      )
    if (action === 'warm') await switchUnit(change.to, true, change.timeout)
    const result = await control(action, change)
    if (action === 'drain' && result.idle === true)
      await switchUnit(change.from, false, change.drainTimeout)
    if (action === 'abort' && result.staged === true)
      await switchUnit(change.to, false, change.drainTimeout)
    return result
  }
}
