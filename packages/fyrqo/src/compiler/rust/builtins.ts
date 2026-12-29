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
const two =
  (name: string): Print =>
  ([x = U, y = U]) =>
    `fyrqo::js::math::${name}(&${x}, &${y})`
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
  'Math.LN10': constant('std::f64::consts::LN_10'),
  'Math.LN2': constant('std::f64::consts::LN_2'),
  'Math.LOG10E': constant('std::f64::consts::LOG10_E'),
  'Math.LOG2E': constant('std::f64::consts::LOG2_E'),
  'Math.PI': constant('std::f64::consts::PI'),
  'Math.SQRT1_2': constant('std::f64::consts::FRAC_1_SQRT_2'),
  'Math.SQRT2': constant('std::f64::consts::SQRT_2'),
  'Math.abs': js('math::abs'),
  'Math.acos': js('math::acos'),
  'Math.acosh': js('math::acosh'),
  'Math.asin': js('math::asin'),
  'Math.asinh': js('math::asinh'),
  'Math.atan': js('math::atan'),
  'Math.atan2': two('atan2'),
  'Math.atanh': js('math::atanh'),
  'Math.cbrt': js('math::cbrt'),
  'Math.ceil': js('math::ceil'),
  'Math.clz32': js('math::clz32'),
  'Math.cos': js('math::cos'),
  'Math.cosh': js('math::cosh'),
  'Math.exp': js('math::exp'),
  'Math.expm1': js('math::expm1'),
  'Math.floor': js('math::floor'),
  'Math.fround': js('math::fround'),
  'Math.hypot': list('hypot'),
  'Math.imul': two('imul'),
  'Math.log': js('math::log'),
  'Math.log10': js('math::log10'),
  'Math.log1p': js('math::log1p'),
  'Math.log2': js('math::log2'),
  'Math.max': list('max'),
  'Math.min': list('min'),
  'Math.pow': two('pow'),
  'Math.round': js('math::round'),
  'Math.sign': js('math::sign'),
  'Math.sin': js('math::sin'),
  'Math.sinh': js('math::sinh'),
  'Math.sqrt': js('math::sqrt'),
  'Math.tan': js('math::tan'),
  'Math.tanh': js('math::tanh'),
  'Math.trunc': js('math::trunc'),
  'Number.EPSILON': constant('f64::EPSILON'),
  'Number.MAX_SAFE_INTEGER': constant('9007199254740991.0'),
  'Number.MAX_VALUE': constant('f64::MAX'),
  'Number.MIN_SAFE_INTEGER': constant('-9007199254740991.0'),
  'Number.MIN_VALUE': constant('f64::from_bits(1)'),
  'Number.NEGATIVE_INFINITY': constant('f64::NEG_INFINITY'),
  'Number.NaN': constant('f64::NAN'),
  'Number.POSITIVE_INFINITY': constant('f64::INFINITY'),
  'Number.isFinite': test('is_finite'),
  'Number.isInteger': test('is_integer'),
  'Number.isNaN': test('is_nan'),
  'Number.isSafeInteger': test('holds_safe_integer'),
  'Number.parseFloat': js('parse_float'),
  'Number.parseInt': integer,
  'Object.entries': ([x = U], known) =>
    `fyrqo::js::object_entries(${known ? '&' : ''}${object(x, known)})`,
  // Portable code never changes an object, so nothing tells one that can't be changed.
  'Object.freeze': ([x = U]) => x,
  'Object.fromEntries': ([x = U]) => `fyrqo::js::object_from_entries(&${x})?`,
  'Object.hasOwn': ([x = U, key = U]) => `${V}::Bool(fyrqo::js::has_own(&${x}, &${key})?)`,
  'Object.keys': ([x = U], known) => `${object(x, known)}.keys()`,
  'Object.values': ([x = U], known) => `${object(x, known)}.values()`,
  'performance.now': () => 'fyrqo::js::performance_now()',
}

/** The Rust of `name`, called with `args` when it is a function. */
export const builtin = (name: Builtin, args: readonly string[], known: Known | undefined): string =>
  BUILTINS[name](args, known)
