import { expect, test } from 'bun:test'
import { block, functionBody, rust } from '../../src/compiler/rust/print.ts'
import type { Ending, Place, Value } from '../../src/compiler/targets/form.ts'
import type { Assignment } from '../../src/compiler/targets/operators.ts'

const number = (value: number): Value => ({ op: 'number', value })
const x: Value = { op: 'rust', code: 'x' }

test('code that has no operation yet is written as it is, inside of one that has', () => {
  expect(rust({ op: 'math', operator: '**', left: x, right: number(2), at: 0 })).toBe(
    'fyrqo::js::math::pow(&x, &fyrqo::Value::Number(2.0))',
  )
})

test('numbers are written as Rust has them', () => {
  const written = [1, 0.5, 1e21, 1.5e300, Number.NaN, Number.POSITIVE_INFINITY].map((n) =>
    rust(number(n)).slice('fyrqo::Value::Number('.length, -1),
  )
  expect(written).toEqual(['1.0', '0.5', '1.0e+21', '1.5e+300', 'f64::NAN', 'f64::INFINITY'])
})

test('one side of `&&`, `||` and `??` runs only when the other does not decide', () => {
  const both = (operator: '&&' | '||' | '??') =>
    rust({ op: 'logical', operator, left: x, right: { op: 'null' }, name: 't' })
  expect(both('&&')).toBe('{ let t = x; if t.truthy() { fyrqo::Value::Null } else { t } }')
  expect(both('||')).toBe('{ let t = x; if t.truthy() { t } else { fyrqo::Value::Null } }')
  expect(both('??')).toBe('{ let t = x; if t.is_nullish() { fyrqo::Value::Null } else { t } }')
})

test('a record that is only another one spread is a copy of it', () => {
  const a = { fields: [{ name: 'a', value: x }] }
  expect(rust({ op: 'record', parts: [a], at: 0 })).toBe(
    'fyrqo::Value::record({ static NAMES: [fyrqo::js::Key; 1] = [fyrqo::js::Key::fixed("a")]; &NAMES }, [x])',
  )
  expect(rust({ op: 'record', parts: [{ spread: x }], at: 0 })).toBe('fyrqo::js::merge(vec![x])')
  expect(rust({ op: 'record', parts: [], at: 0 })).toStartWith('fyrqo::Value::fields(vec![')
})

test('a list with a spread takes what the value gives when it is iterated', () => {
  const items = [
    { spread: false, value: x },
    { spread: true, value: x },
  ]
  expect(rust({ op: 'list', items: items.slice(0, 1), at: 0 })).toBe('fyrqo::Value::array(vec![x])')
  expect(rust({ op: 'list', items, at: 0 })).toBe(
    'fyrqo::js::spread_array(vec![fyrqo::js::Item::One(x), fyrqo::js::Item::Many(fyrqo::js::iterable(&x)?)])',
  )
})

const user = { is: 'variable', name: 'v_user' } as const
const name = (changes: boolean): Value => ({ op: 'name', place: user, changes, at: 0 })
const field = (of: Value, known?: 'some'): Value => ({
  op: 'field',
  of,
  known,
  name: 'age',
  at: 0,
})

test('a member is read without a copy of what a variable holds, unless it may change', () => {
  expect(rust(name(false))).toBe('v_user.clone()')
  expect(rust(field(name(false)))).toBe('v_user.read("age")?')
  expect(rust(field(name(false), 'some'))).toBe('v_user.get("age")')
  expect(rust(field(name(true)))).toBe('v_user.clone().read("age")?')
})

test('`?.` ends its whole chain', () => {
  const of: Value = { op: 'maybe', value: name(false), name: 't', label: 'c' }
  expect(rust({ op: 'chain', label: 'c', value: field(of, 'some') })).toBe(
    `'c: { ({ let t = &v_user; if t.is_nullish() { break 'c fyrqo::Value::Undefined; } t }).get("age") }`,
  )
})

test('a method that a value may lack is looked up before the arguments run', () => {
  const repeat = (sure: boolean, helpers: { on: string; args: string[] } | undefined): string =>
    rust({
      op: 'method',
      on: { value: name(false), known: sure ? 'text' : undefined, sure, shown: 'user.repeat' },
      name: 'repeat',
      args: [x],
      helpers,
      at: 0,
    })
  expect(repeat(true, undefined)).toBe('v_user.try_repeat(&x)?')
  expect(repeat(false, undefined)).toBe(
    'v_user.on(fyrqo::js::kind::TEXT, "user.repeat")?.try_repeat(&x)?',
  )
  expect(repeat(false, { on: 'r', args: ['a'] })).toBe(
    '{ let r = &v_user; r.there("user.repeat")?; let a = x; r.on(fyrqo::js::kind::TEXT, "user.repeat")?.try_repeat(&a)? }',
  )
})

test('a call of a function of the app hands on how it ended', () => {
  const call = (waits: boolean): string =>
    rust({ op: 'call', to: 'f_a', args: [x, { op: 'undefined' }], waits, at: 0 })
  expect(call(false)).toBe('f_a(x, fyrqo::Value::Undefined)?')
  expect(call(true)).toBe('f_a(x, fyrqo::Value::Undefined).await?')
})

test('what JavaScript gives has a default for an argument that is left out', () => {
  const number = (args: Value[]): string =>
    rust({ op: 'builtin', name: 'Number', args, known: undefined, at: 0 })
  expect(number([])).toBe('fyrqo::js::number(&fyrqo::Value::Number(0.0))')
  expect(number([x])).toBe('fyrqo::js::number(&x)')
})

test('an assignment goes to a variable, a text that grows or the `let` of a module', () => {
  const set = (place: Place, operator?: Assignment): string =>
    block([{ op: 'set', place, operator, value: x, at: 0 }])
  expect(set(user)).toBe('v_user = x;')
  expect(set(user, '+')).toBe('v_user += &x;')
  expect(set(user, '??')).toBe('if v_user.is_nullish() { v_user = x; }')
  expect(set({ is: 'text', name: 'v_csv' }, '+')).toBe('v_csv.push(&x);')
  const shared: Place = { is: 'module', name: 'st_n', start: 'n_start' }
  expect(set(shared)).toBe('st_n.set(n_start, x);')
  expect(set(shared, '++')).toBe('st_n.update(n_start, fyrqo::js::increment, &x);')
})

test('what a `return` leaves decides what becomes of its value', () => {
  const leaves = (ending: Ending): string => block([{ op: 'return', value: x, ending }])
  expect(leaves({ from: 'handler' })).toBe('return Ok(x);')
  expect(leaves({ from: 'function' })).toBe('return fyrqo::answers::given(x);')
  expect(leaves({ from: 'component' })).toBe('return fyrqo::answers::data_of(x);')
  expect(leaves({ from: 'hook' })).toBe('return Ok(fyrqo::app::Before::Next(x));')
  expect(leaves({ from: 'body', label: 'c' })).toBe("break 'c x;")
  expect(leaves({ from: 'try', response: false })).toBe('return Ok(Some(x));')
  expect(leaves({ from: 'try', response: true })).toBe('return Ok(Some(Ok(x)));')
})

test('an error keeps the default text of its function', () => {
  const thrown = (value: Value | undefined, from: 'function' | 'handler'): string => {
    const error = { is: 'missing', text: { value, sure: false, or: 'Not found' } } as const
    return block([{ op: 'throw', error, ending: { from }, at: 0 }])
  }
  expect(thrown(undefined, 'handler')).toBe('return Err(fyrqo::error(404, "Not found"));')
  expect(thrown(x, 'function')).toBe(
    'return Err(fyrqo::error(404, fyrqo::js::text_or(&x, "Not found")).into());',
  )
})

test('a function that calls others looks at the stack before the defaults of its parameters run', () => {
  const of: Value = { op: 'default', value: { op: 'helper', name: 'p0', last: true }, or: x }
  const takes = [{ op: 'keep', name: 'd', value: of }] as const
  const body = (calls: boolean): string =>
    functionBody({ takes, does: { gives: x, ending: { from: 'function' } }, calls })
  expect(body(true)).toStartWith('fyrqo::stack::check()?; let d = { let v = p0;')
  expect(body(false)).toStartWith('let d = ')
  expect(body(false)).toEndWith(' fyrqo::answers::given(x)')
})
