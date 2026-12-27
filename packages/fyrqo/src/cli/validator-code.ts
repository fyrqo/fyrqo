/** Compile JSON Schema once, to static functions for the two server targets (RFC 0021).
 * Only generated identifiers and fixed operators enter executable positions.
 */
import { rustStr } from '#compiler/rust'
import { isRecord, record } from '#config/guards'
import { scriptJson } from '#config/text'
import {
  type CheckNode,
  CheckNodes,
  isPrinted,
  type Json,
  type Limit,
  list,
  NONE,
  NOT_ONE,
  NOTHING,
  quote,
} from './validator-nodes.ts'

/** JSON as an expression. In a literal `__proto__` would name the prototype; in JSON it is a field. */
const literal = (json: string): string =>
  json.includes('__proto__') ? `JSON.parse(${scriptJson(json)})` : json

/** The schemas for the same value: each gets what the one before it made of it. */
function jsOthers(n: CheckNode): string[] {
  const wrong = (message: string): string =>
    `e.push({path:p,message:${scriptJson(message)}});return v`
  const out = n.all.map((sub, i) => `${i ? 'if(e.length<h.limit)' : ''}v=${sub}(v,p,e,t);`)
  if (n.all.length) out.push('if(e.length>=h.limit)return v;')
  const tries = (sub: string, then: string): string =>
    `{const err=h.probe(),a=${sub}(v,p,err,t);if(err.length<h.limit){${then}}}`
  if (n.any) out.push(`a:{${n.any.map((sub) => tries(sub, 'v=a;break a')).join('')}${wrong(NONE)}}`)
  if (n.one) {
    out.push('{let n=0,b;')
    for (const sub of n.one) out.push(tries(sub, `if(n++){${wrong(NOT_ONE)}}b=a`))
    out.push(`if(!n){${wrong(NOT_ONE)}}v=b}`)
  }
  if (n.not) out.push(tries(n.not, wrong(NOTHING)))
  return out
}

function js(name: string, n: CheckNode): string {
  if (n.file)
    return `function ${name}(x,p,e){return h.checkFile(${scriptJson(n.file)},x,p,e,${n.types.includes('null')})}`
  if (n.nothing)
    return `function ${name}(x,p,e){e.push({path:p,message:${scriptJson(NOTHING)}});return x}`
  const others = jsOthers(n)
  const out = [
    `function ${name}(x,p,e,t){${n.all.length || n.any || n.one ? 'let' : 'const'} v=${n.types.length ? `t?h.coerce(${scriptJson(n.types)},x):x` : 'x'};`,
    ...others,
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
  if (n.object && (!n.types.length || n.types.includes('object'))) {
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
    for (const name of n.needs)
      out.push(
        `if(e.length<h.limit&&!Object.hasOwn(v,${scriptJson(name)}))e.push({path:p+${scriptJson(`/${name}`)},message:"Required"});`,
      )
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

/** The same as `jsOthers`. */
function rustOthers(n: CheckNode): string[] {
  const wrong = (message: string): string => `h::error(e,p,${rustStr(message)});return v;`
  const out = n.all.map((sub, i) => `${i ? 'if !e.full()' : ''}{v=${sub}(&v,p,e,t);}`)
  if (n.all.length) out.push('if e.full(){return v;}')
  const tries = (sub: string, then: string): string =>
    `{let mut err=h::Issues::probe();let a=${sub}(&v,p,&mut err,t);if err.is_empty(){${then}}}`
  if (n.any)
    out.push(`v='a:{${n.any.map((sub) => tries(sub, "break 'a a;")).join('')}${wrong(NONE)}};`)
  if (n.one) {
    out.push('{let mut b=None;')
    for (const sub of n.one) out.push(tries(sub, `if b.is_some(){${wrong(NOT_ONE)}}b=Some(a);`))
    out.push(`let Some(b)=b else{${wrong(NOT_ONE)}};v=b;}`)
  }
  if (n.not) out.push(tries(n.not, wrong(NOTHING)))
  return out
}

function rust(name: string, n: CheckNode): string {
  const out = [`fn ${name}(x:&Value,p:&h::Path,e:&mut h::Issues,t:bool)->Value{`]
  if (n.nothing) return `${out[0]}h::error(e,p,${rustStr(NOTHING)});x.clone()}`
  if (n.file) {
    const max = n.file.maxBytes
    const types = list(n.file.types).map(rustStr)
    return `${out[0]}h::file(x,p,e,${typeof max === 'number' && Number.isSafeInteger(max) && max >= 0 ? `Some(${max})` : 'None'},&[${types.join(',')}],${n.types.includes('null')})}`
  }
  const types = `&[${n.types.map(rustStr).join(',')}]`
  const fail = (test: string, message: string) =>
    out.push(`if ${test}{h::error(e,p,${rustStr(message)});return v;}`)
  const variable = n.all.length || n.any || n.one ? 'mut v' : 'v'
  out.push(
    n.types.length
      ? `let ${variable}=if t{h::coerce(${types},x)}else{x.clone()};`
      : `let ${variable}=x.clone();`,
    ...rustOthers(n),
  )
  if (n.types.length) fail(`!h::accepts(${types},&v)`, `Expected ${n.types.join(' or ')}`)
  for (const c of n.choices) {
    // Half an emoji is no text in Rust.
    const words = c.values
      .map((json): unknown => JSON.parse(json))
      .filter((x): x is string => typeof x === 'string' && !/\p{Surrogate}/u.test(x))
    const values =
      words.length === c.values.length
        ? `!h::word(&[${words.map((x) => rustStr(x)).join(',')}],&v)`
        : `!h::choice(&[${c.values.map((x) => rustStr(x)).join(',')}],&v)`
    fail(values, c.message)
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
  if (n.object && (!n.types.length || n.types.includes('object'))) {
    const others =
      n.extra === undefined
        ? 'h::Others::Kept'
        : n.extra
          ? `h::Others::Checked(${n.extra})`
          : 'h::Others::Refused'
    const fields = n.fields.map(
      (f) =>
        `(${rustStr(f.name)},${f.required},${f.fallback === undefined ? 'None' : `Some(${rustStr(f.fallback)})`},${f.list ? `|x,p,e,t|${f.check}(&h::listed(x,t),p,e,t)` : f.check})`,
    )
    out.push(
      `if let Value::Object(obj)=&v{return h::object(obj,p,e,t,&[${fields.join(',')}],&[${n.needs.map(rustStr).join(',')}],${others});}`,
    )
  }
  return `${out.join('')}v}`
}

/** Writes a check for each of the distinct schemas in `operations`, but those to `skip`. `roots`: the name by schema. */
export function checksOf(
  operations: Json,
  write: (name: string, node: CheckNode) => string,
  skip: (schema: Json) => boolean = () => false,
): { emitted: string[]; roots: Map<string, string> } {
  const roots = new Map<string, string>()
  const emitted: string[] = []
  const nodes = new CheckNodes((node) => {
    const name = `v${emitted.length}`
    emitted.push(write(name, node))
    return name
  })
  for (const op of Object.values(operations)) {
    if (!isRecord(op)) continue
    for (const raw of [
      op.params,
      op.query,
      op.body,
      ...Object.values(record(op.responses) ?? {}),
    ]) {
      if (!isRecord(raw) || !Object.keys(raw).length || skip(raw) || !isPrinted(raw)) continue
      roots.set(quote(raw), nodes.of(raw))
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
