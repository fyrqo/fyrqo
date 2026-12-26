/** The Rust of what JavaScript gives by a global name (`targets/builtins.ts`). */

import type { Builtin } from '../targets/builtins.ts'
import type { Known } from '../targets/form.ts'

const V = 'fyrqo::Value'
const U = `${V}::Undefined`

/** `args`: the Rust of each argument. `known`: what is known of the first. */
type Print = (args: readonly string[], known: Known | undefined) => string

/** A function of one value in `fyrqo::js`. */
const js =
  (name: string): Print =>
  ([x = U]) =>
    `fyrqo::js::${name}(&${x})`
const test =
  (name: string): Print =>
  (args, known) =>
    `${V}::Bool(${js(name)(args, known)})`
const list =
  (name: string): Print =>
  (args) =>
    `fyrqo::js::math::${name}(&[${args.join(', ')}])`
const constant =
  (code: string): Print =>
  () =>
    `${V}::Number(${code})`
const integer: Print = ([text = U, radix]) =>
  radix ? `fyrqo::js::parse_int_radix(&${text}, &${radix})` : `fyrqo::js::parse_int(&${text})`
/** The object whose keys or values are asked for. What the check gives is borrowed. */
const object = (value: string, known: Known | undefined): string =>
  known ? value : `fyrqo::js::object(&${value})?`

const BUILTINS: Readonly<Record<Builtin, Print>> = {
  Boolean: js('boolean'),
  Number: ([x = `${V}::Number(0.0)`]) => `fyrqo::js::number(&${x})`,
  String: ([x = `${V}::str("")`]) => `fyrqo::js::string(&${x})`,
  encodeURIComponent: ([x = U]) =>
    `${V}::str(fyrqo::router::encode_uri_component(&${x}.to_js_string()))`,
  parseFloat: js('parse_float'),
  parseInt: integer,
  'Array.isArray': test('is_array'),
  'Date.now': () => 'fyrqo::js::date_now()',
  'Date.toISOString': ([x]) =>
    x === undefined ? 'fyrqo::js::iso_now()' : `fyrqo::js::date_iso(&${x})?`,
  'JSON.parse': ([x = U]) => `fyrqo::js::json_parse(&${x}.to_js_string())?`,
  'JSON.stringify': ([x = U]) => `${x}.to_json().map_or(${U}, ${V}::str)`,
  'Math.E': constant('std::f64::consts::E'),
  'Math.PI': constant('std::f64::consts::PI'),
  'Math.abs': js('math::abs'),
  'Math.ceil': js('math::ceil'),
  'Math.floor': js('math::floor'),
  'Math.max': list('max'),
  'Math.min': list('min'),
  'Math.pow': ([x = U, y = U]) => `fyrqo::js::math::pow(&${x}, &${y})`,
  'Math.round': js('math::round'),
  'Math.sign': js('math::sign'),
  'Math.sqrt': js('math::sqrt'),
  'Math.trunc': js('math::trunc'),
  'Number.EPSILON': constant('f64::EPSILON'),
  'Number.MAX_SAFE_INTEGER': constant('9007199254740991.0'),
  'Number.MIN_SAFE_INTEGER': constant('-9007199254740991.0'),
  'Number.isInteger': test('is_integer'),
  'Number.parseFloat': js('parse_float'),
  'Number.parseInt': integer,
  'Object.entries': ([x = U], known) =>
    `fyrqo::js::object_entries(${known ? '&' : ''}${object(x, known)})`,
  'Object.keys': ([x = U], known) => `${object(x, known)}.keys()`,
  'Object.values': ([x = U], known) => `${object(x, known)}.values()`,
  'performance.now': () => 'fyrqo::js::performance_now()',
}

/** The Rust of `name`, called with `args` when it is a function. */
export const builtin = (name: Builtin, args: readonly string[], known: Known | undefined): string =>
  BUILTINS[name](args, known)
