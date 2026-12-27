/** Compile JSON Schema once, to static functions for the two server targets (RFC 0021).
 * Only generated identifiers and fixed operators enter executable positions.
 */
import { rustStr } from '#compiler/rust'
import { isRecord, record } from '#config/guards'
import { scriptJson } from '#config/text'
import { holdsList } from '#openapi/portable'

type Json = Record<string, unknown>
export type Field = {
  name: string
  required: boolean
  fallback?: string | undefined
  /** Whether the field holds a list: one text from a URL or a form is a list of one. */
  list: boolean
  check: string
}
export type Limit = { op: string; value: number; message: string }
export interface CheckNode {
  name: string
  types: string[]
  file: Json | undefined
  choices: { values: string[]; message: string }[]
  union: string[] | undefined
  lengths: Limit[]
  numbers: Limit[]
  sizes: Limit[]
  pattern: string | undefined
  format: string | undefined
  item: string | undefined
  fields: Field[]
  extra: string | false | undefined
}

const quote = (value: unknown) => JSON.stringify(value)
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
function limits(s: Json, unit: string, keys: string[]): Limit[] {
  return keys.flatMap((key, i) => {
    const value = s[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) return []
    const op = ['<', '>', '<=', '>='][i] ?? '<'
    const label = ['At least', 'At most', 'Greater than', 'Less than'][i]
    const suffix = unit ? ` ${unit}${value === 1 ? '' : 's'}` : ''
    return [{ op, value, message: `${label} ${value}${suffix}` }]
  })
}

/** Each distinct subtree has one body, including named schemas used by multiple routes. */
function node(name: string, s: Json, visit: (s: Json) => string): CheckNode {
  const choices: CheckNode['choices'] = []
  if (Object.hasOwn(s, 'const'))
    choices.push({ values: [quote(s.const)], message: `Expected ${quote(s.const)}` })
  if (Array.isArray(s.enum)) {
    const values = s.enum.map(quote)
    choices.push({ values, message: `Expected one of: ${values.join(', ')}` })
  }
  const required = new Set(list(s.required))
  const fields = Object.entries(record(s.properties) ?? {}).map(([name, raw]) => {
    const prop = record(raw) ?? {}
    return {
      name,
      required: required.has(name),
      fallback: Object.hasOwn(prop, 'default') ? quote(prop.default) : undefined,
      list: holdsList(prop, prop),
      check: visit(prop),
    }
  })
  return {
    name,
    types: typeof s.type === 'string' ? [s.type] : list(s.type),
    file: record(s['x-fyrqo-file']),
    choices,
    union: Array.isArray(s.anyOf)
      ? s.anyOf.map((branch) => visit(record(branch) ?? {}))
      : undefined,
    lengths: limits(s, 'character', ['minLength', 'maxLength']),
    sizes: limits(s, 'item', ['minItems', 'maxItems']),
    numbers: limits(s, '', ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']),
    pattern: typeof s.pattern === 'string' ? s.pattern : undefined,
    format: typeof s.format === 'string' ? s.format : undefined,
    item: isRecord(s.items) ? visit(s.items) : undefined,
    fields,
    extra: isRecord(s.additionalProperties)
      ? visit(s.additionalProperties)
      : s.additionalProperties === false
        ? false
        : undefined,
  }
}

/** JSON as an expression. In a literal `__proto__` would name the prototype; in JSON it is a field. */
const literal = (json: string): string =>
  json.includes('__proto__') ? `JSON.parse(${scriptJson(json)})` : json

function js(n: CheckNode): string {
  if (n.file)
    return `function ${n.name}(x,p,e){return h.checkFile(${scriptJson(n.file)},x,p,e,${n.types.includes('null')})}`
  const out = [
    `function ${n.name}(x,p,e,t){const v=${n.types.length ? `t?h.coerce(${scriptJson(n.types)},x):x` : 'x'};`,
  ]
  const fail = (test: string, message: string) =>
    out.push(`if(${test}){e.push({path:p,message:${scriptJson(message)}});return v}`)
  if (n.types.length)
    fail(
      n.types.map((k) => `!h.matches(${scriptJson(k)},v)`).join('&&'),
      `Expected ${n.types.join(' or ')}`,
    )
  for (const c of n.choices)
    fail(`!${literal(`[${c.values.join(',')}]`)}.some(x=>h.same(x,v))`, c.message)
  if (n.union) {
    for (const sub of n.union)
      out.push(`{const err=h.probe(),a=${sub}(x,p,err,t);if(err.length<h.limit)return a}`)
    out.push('e.push({path:p,message:"Does not match any allowed schema"});return v}')
    return out.join('')
  }
  const test = (expr: string, message: string) =>
    out.push(`if(${expr})e.push({path:p,message:${scriptJson(message)}});`)
  const bounds = (limits: Limit[], expr: string) => {
    for (const l of limits) test(`${expr}${l.op}${l.value}`, l.message)
  }
  if (n.lengths.length || n.pattern !== undefined || n.format) {
    out.push('if(typeof v==="string"){')
    if (n.lengths.length) out.push('const len=[...v].length;')
    bounds(n.lengths, 'len')
    if (n.pattern !== undefined)
      test(`!h.patternOf(${scriptJson(n.pattern)}).test(v)`, `Does not match ${n.pattern}`)
    if (n.format)
      test(
        `Object.hasOwn(h.formats,${scriptJson(n.format)})&&!h.formats[${scriptJson(n.format)}].test(v)`,
        `Invalid ${n.format}`,
      )
    out.push('}')
  }
  if (n.numbers.length) {
    out.push('if(typeof v==="number"){')
    bounds(n.numbers, 'v')
    out.push('}')
  }
  if (n.sizes.length || n.item) {
    out.push('if(Array.isArray(v)){')
    bounds(n.sizes, 'v.length')
    for (const l of n.sizes) if (l.op === '>') out.push(`if(v.length>${l.value})return v;`)
    if (n.item)
      out.push(
        `const a=[];for(let i=0;i<v.length&&e.length<h.limit;i++)a.push(${n.item}(v[i],p+"/"+i,e,t));return a`,
      )
    out.push('}')
  }
  if (!n.types.length || n.types.includes('object')) {
    out.push('if(v&&typeof v==="object"&&!Array.isArray(v)){const o={};')
    for (const f of n.fields) {
      const k = scriptJson(f.name),
        at = `p+${scriptJson(`/${f.name}`)}`,
        x = f.list ? `t&&typeof v[${k}]==="string"?[v[${k}]]:v[${k}]` : `v[${k}]`
      out.push(
        `if(e.length>=h.limit)return o;if(Object.hasOwn(v,${k})&&v[${k}]!==undefined)h.put(o,${k},${f.check}(${x},${at},e,t));`,
      )
      if (f.fallback !== undefined)
        out.push(`else h.put(o,${k},JSON.parse(${scriptJson(f.fallback)}));`)
      else if (f.required) out.push(`else e.push({path:${at},message:"Required"});`)
    }
    const skip = n.fields.map((f) => `k===${scriptJson(f.name)}`).join('||')
    out.push(
      `for(const k of Object.keys(v)){if(e.length>=h.limit)break;if(${skip ? `${skip}||` : ''}v[k]===undefined)continue;`,
    )
    out.push(
      n.extra === false
        ? 'e.push({path:p+"/"+k,message:"Unknown property"})'
        : `h.put(o,k,${n.extra ? `${n.extra}(v[k],p+"/"+k,e,t)` : 'v[k]'})`,
    )
    out.push('}return o}')
  }
  return `${out.join('')}return v}`
}

function rust(n: CheckNode): string {
  const out = [`fn ${n.name}(x:&Value,p:&h::Path,e:&mut h::Issues,t:bool)->Value{`]
  if (n.file) {
    const max = n.file.maxBytes
    const types = list(n.file.types).map(rustStr)
    return `${out[0]}h::file(x,p,e,${typeof max === 'number' && Number.isSafeInteger(max) && max >= 0 ? `Some(${max})` : 'None'},&[${types.join(',')}],${n.types.includes('null')})}`
  }
  const types = `&[${n.types.map(rustStr).join(',')}]`
  const fail = (test: string, message: string) =>
    out.push(`if ${test}{h::error(e,p,${rustStr(message)});return v;}`)
  if (n.types.length) {
    out.push(`let v=if t{h::coerce(${types},x)}else{x.clone()};`)
    fail(`!h::accepts(${types},&v)`, `Expected ${n.types.join(' or ')}`)
  } else out.push('let v=x.clone();')
  for (const c of n.choices) fail(`!h::choice(&[${c.values.map(rustStr).join(',')}],&v)`, c.message)
  if (n.union) {
    for (const sub of n.union)
      out.push(
        `{let mut err=h::Issues::probe();let a=${sub}(x,p,&mut err,t);if err.is_empty(){return a;}}`,
      )
    out.push('h::error(e,p,"Does not match any allowed schema");v}')
    return out.join('')
  }
  const test = (expr: string, message: string) =>
    out.push(`if ${expr}{h::error(e,p,${rustStr(message)});}`)
  const bounds = (limits: Limit[], expr: string) => {
    for (const l of limits) test(`${expr} ${l.op} ${l.value}_f64`, l.message)
  }
  if (n.lengths.length || n.pattern !== undefined || n.format) {
    out.push('if let Value::String(text)=&v{')
    if (n.lengths.length) out.push('let len=text.chars().count() as f64;')
    bounds(n.lengths, 'len')
    if (n.pattern !== undefined)
      test(`!h::pattern(${rustStr(n.pattern)},text)`, `Does not match ${n.pattern}`)
    if (n.format) test(`!h::format(${rustStr(n.format)},text)`, `Invalid ${n.format}`)
    out.push('}')
  }
  if (n.numbers.length) {
    out.push('if let Value::Number(num)=&v{')
    bounds(n.numbers, '*num')
    out.push('}')
  }
  if (n.sizes.length || n.item) {
    out.push('if let Value::Array(a)=&v{')
    bounds(n.sizes, '(a.len() as f64)')
    for (const l of n.sizes)
      if (l.op === '>') out.push(`if (a.len() as f64)>${l.value}_f64{return v;}`)
    if (n.item)
      out.push(
        `let mut out=Vec::new();for(i,a)in a.iter().enumerate(){if e.full(){break;}out.push(${n.item}(a,&h::Path::Item(p,i),e,t));}return Value::array(out);`,
      )
    out.push('}')
  }
  if (!n.types.length || n.types.includes('object')) {
    const fields = n.fields.map(
      (f) =>
        `(${rustStr(f.name)},${f.required},${f.fallback === undefined ? 'None' : `Some(${rustStr(f.fallback)})`},${f.list ? `|x,p,e,t|${f.check}(&h::listed(x,t),p,e,t)` : f.check})`,
    )
    out.push(
      `if let Value::Object(obj)=&v{return h::object(obj,p,e,t,&[${fields.join(',')}],${n.extra === false},${n.extra ? `Some(${n.extra})` : 'None'});}`,
    )
  }
  return `${out.join('')}v}`
}

// Complex branches and local references use the same checked interpreter in both runtimes.
function compiled(s: unknown): boolean {
  if (!isRecord(s)) return false
  if (s.$ref || s.oneOf || s.allOf || s.not !== undefined || s.$defs || s.definitions) return false
  if (
    Array.isArray(s.anyOf) &&
    (Object.keys(s).some(
      (k) => !['anyOf', 'title', 'description', 'examples', 'default', 'deprecated'].includes(k),
    ) ||
      !s.anyOf.every(compiled))
  )
    return false
  const props = record(s.properties) ?? {}
  if (list(s.required).some((k) => !Object.hasOwn(props, k))) return false
  return (
    Object.values(props).every(compiled) &&
    (s.items === undefined || compiled(s.items)) &&
    (!isRecord(s.additionalProperties) || compiled(s.additionalProperties))
  )
}

/** Writes a check for each of the distinct schemas in `operations`, but those to `skip`. `roots`: the name by schema. */
export function checksOf(
  operations: Json,
  write: (node: CheckNode) => string,
  skip: (schema: Json) => boolean = () => false,
): { emitted: string[]; roots: Map<string, string> } {
  const nodes = new Map<string, string>()
  const roots = new Map<string, string>()
  const emitted: string[] = []
  function visit(schema: Json): string {
    const key = quote(schema)
    const known = nodes.get(key)
    if (known) return known
    const name = `v${nodes.size}`
    nodes.set(key, name)
    emitted.push(write(node(name, schema, visit)))
    return name
  }
  for (const op of Object.values(operations)) {
    if (!isRecord(op)) continue
    for (const raw of [
      op.params,
      op.query,
      op.body,
      ...Object.values(record(op.responses) ?? {}),
    ]) {
      if (!isRecord(raw) || !Object.keys(raw).length || skip(raw) || !compiled(raw)) continue
      roots.set(quote(raw), visit(raw))
    }
  }
  return { emitted, roots }
}

/** Produce the entry registration from the actual operation schemas of the selected service, but those to `skip`. */
export function validatorCode(
  operations: Json,
  target: 'js' | 'rust',
  skip: (schema: Json) => boolean = () => false,
): string {
  const { emitted, roots } = checksOf(operations, target === 'rust' ? rust : js, skip)
  if (!roots.size) return ''
  const code = emitted.join('\n')
  if (target === 'js')
    return `app.bindValidators(h=>{${code}\nreturn new Map([${[...roots].map(([key, id]) => `[${scriptJson(key)},${id}]`).join(',')}])})\n`
  return `#[allow(unused_variables, clippy::all)]\nmod validators {
use fyrqo::{js::Value,schema::compiled as h};
${code}
pub(super) const RULES:h::Rules=&[${[...roots].map(([key, id]) => `(${rustStr(key)},${id})`).join(',')}];\n}\n`
}
