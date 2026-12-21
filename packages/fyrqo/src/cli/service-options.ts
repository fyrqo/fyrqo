import { isPlainObject, isRecord } from '#config/guards'
import type { Plugin } from '#server'
import type { FyrqoConfig } from './config.ts'
import type { ServiceConfig } from './service-types.ts'

/** A plugin's original index in the project, start file or named list. */
export interface PluginSelection {
  indices: number[]
  total: number
}

/** Each layer owns its definitions. A replacement runs in its new layer, once. */
export function selectPlugins(
  root: readonly Plugin[] = [],
  file: readonly Plugin[] = [],
  named: readonly Plugin[] = [],
  exclude: readonly string[] = [],
) {
  const removed = new Set(exclude)
  const layers = [root, file, named]
  const owner = new Map<string, number>()
  for (const [layer, plugins] of layers.entries()) {
    for (const p of plugins) {
      if (!isRecord(p) || typeof p.name !== 'string') throw new Error('Expected a named plugin')
      if (owner.get(p.name) === layer)
        throw new Error(`plugin ${p.name} is listed twice in \`plugins\``)
      owner.set(p.name, layer)
    }
  }
  for (const name of removed) {
    if (!owner.has(name) || owner.get(name) === 2)
      throw new Error(`excludePlugins: "${name}" must name an inherited plugin`)
  }
  const plugins: Plugin[] = []
  const selection = layers.map((list, i) => {
    const indices: number[] = []
    for (const [index, plugin] of list.entries()) {
      if (owner.get(plugin.name) !== i || removed.has(plugin.name)) continue
      indices.push(index)
      plugins.push(plugin)
    }
    return { indices, total: list.length }
  })
  return { plugins, selection }
}

/** Implements inherit:false without disabling workspace routing or changing output ownership. */
export function inheritedOptions(app: FyrqoConfig, entry: ServiceConfig): FyrqoConfig {
  const policy = entry.inherit
  const result: FyrqoConfig = {}
  for (const [key, value] of Object.entries(app)) {
    if (['services', 'defaultService', 'isolation', 'dev', 'types'].includes(key)) continue
    if (
      !['workDir', 'outDir', 'srcDir'].includes(key) &&
      (policy === false || (policy && Reflect.get(policy, key) === false))
    )
      continue
    setOption(result, key, value)
  }
  return result
}

// Data keys such as header names are own properties, never prototype setters.
function setOption(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  })
}

function opaque(key: string) {
  return key === 'adapter' || key === 'driver' || key === 'provider' || key === 'store'
}

function copy(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => copy(item))
  if (opaque(key) || !isPlainObject(value)) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v, k)]))
}

function merge(base: unknown, value: unknown, key: string): unknown {
  if (value === undefined) return copy(base, key)
  // Strategies with different discriminants cannot inherit each other's options.
  if (
    opaque(key) ||
    !isPlainObject(base) ||
    !isPlainObject(value) ||
    ['driver', 'kind', 'type'].some(
      (k) => Object.hasOwn(base, k) && Object.hasOwn(value, k) && base[k] !== value[k],
    )
  )
    return copy(value, key)
  const result: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(base))
    if (!Object.hasOwn(value, k)) setOption(result, k, copy(v, k))
  for (const [k, v] of Object.entries(value))
    setOption(result, k, merge(Object.hasOwn(base, k) ? base[k] : undefined, v, k))
  return result
}

/** Assemble independent plain options. Adapters, executable drivers and plugins are opaque. */
export function overlay(base: FyrqoConfig, local: FyrqoConfig): FyrqoConfig {
  const result: FyrqoConfig = {}
  for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
    if (key === 'plugins') continue
    const before: unknown = Object.hasOwn(base, key) ? Reflect.get(base, key) : undefined
    const after: unknown = Object.hasOwn(local, key) ? Reflect.get(local, key) : undefined
    setOption(result, key, merge(before, after, key))
  }
  return result
}
