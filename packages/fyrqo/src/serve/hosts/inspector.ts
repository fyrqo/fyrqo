import { PROFILE_CPU_SAMPLE_US } from '#config/defaults'
import type { CpuProfiler } from '../profile.ts'

/**
 * CPU profiles from the runtime's inspector (`node:inspector`: Node and Bun, and Deno where it implements it): V8's
 * and JavaScriptCore's sampling profiler through the DevTools protocol's `Profiler` domain, so the result is the
 * `.cpuprofile` DevTools opens. Imported when a profile starts, so a server that never takes one never loads it.
 */
export const inspectorProfiler: CpuProfiler = async () => {
  const { Session } = await import('node:inspector/promises')
  const session = new Session()
  // Throws on a runtime that has the module but no inspector behind it.
  session.connect()
  try {
    await session.post('Profiler.enable')
    await session.post('Profiler.setSamplingInterval', { interval: PROFILE_CPU_SAMPLE_US })
    await session.post('Profiler.start')
  } catch (e) {
    session.disconnect()
    throw e
  }
  return async () => {
    try {
      const { profile } = await session.post('Profiler.stop')
      return JSON.stringify(profile)
    } finally {
      session.disconnect()
    }
  }
}
