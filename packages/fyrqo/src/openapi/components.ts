import { isRecord } from '#config/guards'
import { referenced } from './fields.ts'
import type { JsonSchema } from './schema.ts'

/** Allocate stable names in document order, including collisions with explicitly numbered names. */
export function names() {
  const seen = new Set<string>()
  const next = new Map<string, number>()
  return (base: string) => {
    let name = base
    let n = next.get(base) ?? 2
    while (seen.has(name)) name = base + n++
    next.set(base, n)
    seen.add(name)
    return name
  }
}

const reference = (name: string) => `#/components/schemas/${name}`

/** Move library-local definitions to the document's scope. Only visit schema positions, never examples or constants. */
export function componentSchemas() {
  const components: Record<string, JsonSchema> = Object.create(null)
  const known = new WeakMap<JsonSchema, JsonSchema>()
  let next = 0

  function local(root: JsonSchema): JsonSchema {
    const hit = known.get(root)
    if (hit) return hit
    const refs = new Map<string, string>()
    const lift = (ref: string): string => {
      const had = refs.get(ref)
      if (had) return had
      const target = referenced(root, ref)
      if (typeof target !== 'boolean' && !isRecord(target))
        throw new TypeError(`Unresolved schema reference ${ref}`)
      let name: string
      do {
        name = `Schema${++next}`
      } while (Object.hasOwn(components, name))
      refs.set(ref, reference(name))
      components[name] = typeof target === 'boolean' ? (target ? {} : { not: {} }) : visit(target)
      return reference(name)
    }
    function child(raw: unknown): unknown {
      return isRecord(raw) ? visit(raw) : raw
    }
    function visit(schema: JsonSchema) {
      const out: JsonSchema = {}
      for (const [key, v] of Object.entries(schema)) {
        if (key === '$defs' || key === 'definitions' || key === '$id') continue
        if (key === '$ref' && typeof v === 'string' && v.startsWith('#')) out[key] = lift(v)
        else if (
          (key === 'properties' || key === 'patternProperties' || key === 'dependentSchemas') &&
          isRecord(v)
        )
          out[key] = Object.fromEntries(Object.entries(v).map(([k, p]) => [k, child(p)]))
        else if (
          (key === 'anyOf' || key === 'allOf' || key === 'oneOf' || key === 'prefixItems') &&
          Array.isArray(v)
        )
          out[key] = v.map(child)
        else if (
          [
            'items',
            'additionalProperties',
            'not',
            'contains',
            'if',
            'then',
            'else',
            'propertyNames',
          ].includes(key)
        )
          out[key] = child(v)
        else out[key] = v
      }
      return out
    }
    const json = visit(root)
    const self = refs.get('#')
    const out = self ? { $ref: self } : json
    known.set(root, out)
    return out
  }

  function named(name: string, json: JsonSchema): JsonSchema {
    const had = components[name]
    const ref = { $ref: reference(name) }
    if (!had) components[name] = json
    else if (JSON.stringify(had) !== JSON.stringify(json)) {
      const { description: old, ...left } = had
      const { description, ...right } = json
      if (JSON.stringify(left) !== JSON.stringify(right))
        throw new Error(`[fyrqo] openapi: two different schemas are named "${name}".`)
      if (description !== undefined && description !== old) return { ...ref, description }
    }
    return ref
  }
  return { components, named, local }
}
