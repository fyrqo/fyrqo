import { readEnv, resolveEnv, type Stage } from '#config'
import { compressesAtOnce } from '#config/at-once'
import {
  ENV_STAGE,
  HEALTH_PATH,
  METRICS_PATH,
  PROFILE_CPU_MAX_SECONDS,
  PROFILE_PATH,
  READY_PATH,
} from '#config/defaults'
import type { Maybe } from '#config/maybe'
import type { Compressor } from './compress.ts'
import type { Profile } from './profile.ts'
import type { CompressionOptions, ServeOptions } from './types.ts'

/** The stage the server runs in (`FYRQO_STAGE`). */
export function stageOf(): Stage {
  const s = readEnv(ENV_STAGE)
  return s === 'dev' || s === 'preview' ? s : 'production'
}

/** The settings of a feature that is on in `stage`; null when it is off. */
export function feature<T extends object>(
  value: boolean | { dev?: boolean; preview?: boolean; production?: boolean } | T | undefined,
  stage: Stage,
): T | null {
  if (value === undefined || value === false) return null
  if (value === true) return {} as T
  const keys = Object.keys(value)
  if (keys.length && keys.every((k) => k === 'dev' || k === 'preview' || k === 'production'))
    return resolveEnv(value as { dev?: boolean }, stage, false) ? ({} as T) : null
  return value as T
}

/** `profile` as a server in `stage` runs it, with `FYRQO_PROFILE_TOKEN`'s value; null when off. */
export function profileOf(
  option: ServeOptions['profile'],
  stage: Stage,
  tokenSet: unknown,
): Profile | null {
  const on = feature<{ path?: string; heap?: boolean; cpuMaxSeconds?: number; slow?: number }>(
    option,
    stage,
  )
  if (!on) return null
  const token = typeof tokenSet === 'string' ? tokenSet : ''
  const open = token !== '' || stage === 'dev'
  return {
    path: on.path ?? PROFILE_PATH,
    token,
    heap: open,
    cpu: open,
    cpuMax: on.cpuMaxSeconds ?? PROFILE_CPU_MAX_SECONDS,
    timing: open,
    ...(typeof on.slow === 'number' ? { slow: on.slow } : {}),
  }
}

/** The paths of the server's own answers, which never wait for others; null where the feature is off. */
export function internalPaths(
  options: Pick<ServeOptions, 'health' | 'metrics' | 'profile'>,
  stage: Stage,
) {
  const health = feature<{ path?: string; readyPath?: string }>(options.health, stage)
  const metrics = feature<{ path?: string }>(options.metrics, stage)
  return {
    healthPath: health && (health.path ?? HEALTH_PATH),
    readyPath: health && (health.readyPath ?? READY_PATH),
    metricsPath: metrics && (metrics.path ?? METRICS_PATH),
    profilePath: profileOf(options.profile, stage, undefined)?.path ?? null,
  }
}

/** `server.compression`'s compressor: from the plugin's code; without it (a host made by hand), none, said once. */
export function compressorOf(
  options: ServeOptions,
  settings: CompressionOptions,
): ((...of: Parameters<Compressor['compress']>) => Maybe<Response>) | null {
  if (options.compress) {
    const { compress } = options.compress(settings)
    return compressesAtOnce.get(compress) ?? compress
  }
  console.warn(
    "[fyrqo] server.compression is on, but the server was started without the compression() plugin's code: answers are not compressed",
  )
  return null
}
