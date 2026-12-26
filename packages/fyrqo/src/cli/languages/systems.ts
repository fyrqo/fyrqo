/** The systems a server can be built for: the operating system, the processor and, on Linux, the C library. */
import { existsSync } from 'node:fs'

/** As the config's `system` and `--system` name them. Linux without a further word has glibc, as Debian and Ubuntu do. */
export const SYSTEMS = [
  'linux-x64',
  'linux-arm64',
  'linux-x64-musl',
  'linux-arm64-musl',
  'macos-x64',
  'macos-arm64',
  'windows-x64',
  'windows-arm64',
] as const

export type System = (typeof SYSTEMS)[number]

export const isSystem = (name: string): name is System => SYSTEMS.some((system) => system === name)

export const isWindows = (system: System | undefined): boolean =>
  system?.startsWith('windows-') === true

const OS: Record<string, string> = { linux: 'linux', darwin: 'macos', win32: 'windows' }

/** What tells one Linux from another. Some with glibc have musl installed beside it, for its compiler. */
function hasMusl(there: (file: string) => boolean): boolean {
  if (there('/etc/alpine-release')) return true
  const has = (loader: string): boolean =>
    there(`/lib/${loader}`) || there(`/lib64/${loader}`) || there(`/usr/lib/${loader}`)
  return (
    ['ld-musl-x86_64.so.1', 'ld-musl-aarch64.so.1'].some(has) &&
    !['ld-linux-x86-64.so.2', 'ld-linux-aarch64.so.1'].some(has)
  )
}

/** The system of a machine, or `undefined` for one that has no name here. */
export function systemOf(
  platform: string,
  arch: string,
  there: (file: string) => boolean = existsSync,
): System | undefined {
  const name = `${OS[platform]}-${arch}${platform === 'linux' && hasMusl(there) ? '-musl' : ''}`
  return isSystem(name) ? name : undefined
}

const machine = { asked: false, system: systemOf('', '') }

/** The system of the machine this command runs on. */
export function thisSystem(): System | undefined {
  if (!machine.asked)
    Object.assign(machine, { asked: true, system: systemOf(process.platform, process.arch) })
  return machine.system
}
