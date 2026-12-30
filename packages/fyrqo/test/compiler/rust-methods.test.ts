import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'
import { type Kind, METHODS, methodOf } from '../../src/compiler/rust/methods.ts'

const emit = (body: string): string => {
  const source = `const xs = [1]\nexport async function f(d) { ${body} }`
  return emitModule(scanModule('/app/src/lib/m.ts', 'src/lib/m.ts', source), {
    resolve: () => undefined,
  })
}
const refused = (body: string): string => {
  try {
    emit(body)
  } catch (e) {
    if (e instanceof PortableError) return e.message
    throw e
  }
  return ''
}

const PROTOTYPES: Record<Kind, object> = {
  text: String.prototype,
  list: Array.prototype,
  number: Number.prototype,
  boolean: Boolean.prototype,
  object: Object.prototype,
}
const kinds = Object.entries(PROTOTYPES) as [Kind, object][]
const methodsOf = (prototype: object): string[] =>
  Object.getOwnPropertyNames(prototype).filter(
    (name) => name !== 'constructor' && typeof Reflect.get(prototype, name) === 'function',
  )

/** A call of each portable method, with arguments that suit it. */
const CALLS = new Map(
  Object.entries({
    at: '(1)',
    charAt: '(1)',
    concat: '(d.b)',
    endsWith: "('a')",
    every: '((x) => x)',
    filter: '((x) => x)',
    find: '((x) => x)',
    findIndex: '((x) => x)',
    flatMap: '((x) => [x, x])',
    includes: "('a')",
    indexOf: "('a')",
    join: "('-')",
    lastIndexOf: "('a')",
    map: '((x) => x)',
    padEnd: "(5, '-')",
    padStart: "(5, '-')",
    reduce: '((sum, x) => sum + x, 0)',
    repeat: '(2)',
    replace: "('a', 'b')",
    replaceAll: "('a', 'b')",
    slice: '(1)',
    some: '((x) => x)',
    split: "('a')",
    startsWith: "('a')",
    substring: '(2, 1)',
    toFixed: '(2)',
  }),
)
const call = (name: string): string => `.${name}${CALLS.get(name) ?? '()'}`

describe("the list of portable methods agrees with JavaScript's prototypes", () => {
  test('a method is listed for exactly the kinds that have it', () => {
    for (const [name, method] of Object.entries(METHODS))
      for (const [kind, prototype] of kinds) {
        const there = typeof Reflect.get(prototype, name) === 'function'
        expect([name, kind, method.on.includes(kind)]).toEqual([name, kind, there])
      }
  })

  test('every other method of every kind stops the build', () => {
    // One that gives a copy with a change is written as that change.
    for (const [, prototype] of kinds)
      for (const name of methodsOf(prototype))
        if (!methodOf(name) && name !== 'toSpliced')
          expect([name, refused(`return d.x.${name}(d.y)`)]).toEqual([
            name,
            expect.stringMatching(/is not portable|changes the array itself|needs a function/),
          ])
  })

  test('a listed one compiles, and takes as many arguments as it passes on', () => {
    for (const [name, method] of Object.entries(METHODS)) {
      const on = method.changes ? '[...d.a]' : 'd.a'
      const value = `${on}${call(name)}`
      expect([name, refused(`return ${method.iterator ? `[...${value}]` : value}`)]).toEqual([
        name,
        '',
      ])
      if (method.max === Number.POSITIVE_INFINITY || !method.emit) continue
      const many = `${on}.${name}(${Array(method.max + 1)
        .fill('1')
        .join(', ')})`
      expect([name, refused(`return ${many}`)]).toEqual([name, expect.stringContaining('portable')])
    }
  })

  test('one that changes the array itself says so', () => {
    const samples: Record<Kind, () => unknown> = {
      text: () => 'banana',
      list: () => [3, 1, 2],
      number: () => 1.25,
      boolean: () => true,
      object: () => ({ a: 1 }),
    }
    const run = (name: string, value: unknown): unknown =>
      new Function('v', 'd', `return v${call(name)}`)(value, { b: 'b' })
    for (const [name, method] of Object.entries(METHODS))
      for (const kind of method.on) {
        const value = samples[kind]()
        run(name, value)
        const changed = JSON.stringify(value) !== JSON.stringify(samples[kind]())
        expect([name, kind, method.changes === true]).toEqual([name, kind, changed])
      }
  })
})

test('the guide names every portable method', () => {
  const guide = readFileSync(
    new URL('../../../../docs/guide/rust-backend.md', import.meta.url),
    'utf8',
  )
  const portable = guide.slice(guide.indexOf('## Portable TS'), guide.indexOf('## Outbound HTTP'))
  for (const name of Object.keys(METHODS))
    expect([name, portable.includes(`\`${name}\``) || portable.includes(`xs.${name}()`)]).toEqual([
      name,
      true,
    ])
})

describe('a method that changes the array itself', () => {
  test('stops the build on a value that has a name', () => {
    for (const code of [
      'xs.reverse(); return xs',
      'return xs.reverse()',
      'return d.items.reverse()',
      'return d.items.reverse().map((x) => x)',
      'return d.items?.reverse()',
    ])
      expect(refused(code)).toMatch(/`\.reverse\(\)` changes the array itself.*`\[\.\.\.xs\]/)
    for (const name of ['push', 'unshift', 'splice', 'pop', 'shift'])
      expect(refused(`xs.${name}(1); return xs`)).toContain('changes the list for everybody')
    for (const name of ['fill', 'copyWithin'])
      expect(refused(`xs.${name}(1); return xs`)).toContain('changes the array itself')
    expect(refused('xs.sort(); return xs')).toContain('Call it on a copy: `[...xs].sort()`')
  })

  test('works on the list itself where only its own variable has it', () => {
    const on = (code: string): string => emit(`const ys = [2, 1]; ${code}; return ys`)
    for (const [code, change] of [
      ['ys.push(d.a)', 'push(&mut v_ys, __new)?'],
      ['ys.push(...xs)', 'push_all(&mut v_ys, &__more)?'],
      ['ys.unshift(0)', 'unshift(&mut v_ys, &__more)?'],
      ['ys.pop()', 'pop(&mut v_ys)?'],
      ['ys.shift()', 'shift(&mut v_ys)?'],
      ['ys.splice(0, 1)', 'splice(&mut v_ys, &__from, Some(&__skip), &__more)?'],
      ['ys.reverse()', 'reverse(&mut v_ys)?'],
      ['ys[0] = 3', 'set(&mut v_ys, fyrqo::js::changes::At::Key(&__at0), __new)?'],
      ['d.items.forEach((x) => { ys.push(x) })', 'push(&mut v_ys, __new)?'],
    ] as const)
      expect([code, on(code)]).toEqual([code, expect.stringContaining(`changes::${change}`)])
    expect(on('ys.sort((a, b) => b - a)')).toContain('descending: true, compared: false')
    // One sort for each direction, and none where the factor says that all are the same.
    const either = on('ys.sort((a, b) => (a - b) * d.way)')
    expect(either.match(/changes::to_sort/g)).toHaveLength(2)
    expect(either).toMatch(/js::lt\([^;]*way[^;]*Number\(0\.0\)/)
    // Something else has the list, so it would see the change.
    for (const code of ['const zs = ys', 'const zs = { ys }', 'xs.map(() => ys)'])
      expect(refused(`const ys = [2, 1]; ${code}; ys.push(3); return ys`)).toContain('`ys.push()`')
  })

  test('is portable on one that nothing else holds', () => {
    for (const array of [
      '[...xs]',
      '[1, 2]',
      'd.items.slice()',
      'd.items.map((x) => x)',
      'd.items.filter((x) => x)',
      "d.text.split(',')",
      'Object.keys(d)',
      'd.items.concat(xs)',
      '[...xs].reverse()',
    ])
      expect(emit(`return ${array}.reverse()`)).toContain('.reverse()')
  })
})

describe('an iterator of an array', () => {
  test('is portable where it is read', () => {
    for (const code of [
      'for (const [i, x] of d.xs.entries()) console.log(i, x)',
      'for (const [i, x] of d.xs?.entries() ?? []) console.log(i, x)',
      'for (const i of d.a ? d.xs.keys() : d.ys.keys()) console.log(i)',
      'const [first] = d.xs.values(); return first',
      'return [...d.xs.keys(), ...d.xs.values()]',
    ])
      expect(emit(code)).toContain('fyrqo::js::')
  })

  test('stops the build as a value: no array, and nothing JSON has', () => {
    for (const name of ['entries', 'keys', 'values'])
      for (const code of [
        `return d.xs.${name}()`,
        `const all = d.xs.${name}(); return all`,
        `return d.xs.${name}().length`,
        `return { all: d.xs.${name}() }`,
      ])
        expect(refused(code)).toContain(`[...xs.${name}()]`)
  })
})

describe('.get()', () => {
  test('is for a form, also one a function of the app takes', () => {
    const code = emit(
      'const f = await d.x; return f\n}\nfunction read(form: FormData, name: string) { return form.get(name)',
    )
    // `form!.get(…)` on a form that is not there throws, as in JavaScript.
    expect(code).toMatch(
      /let (\w+) = &v_form; \1\.there\("form\.get"\)\?; fyrqo::js::get_or_null\(\1, &v_name\.clone\(\)\)/,
    )
  })

  test('also one that may be missing, is taken apart, or is a field of an object', () => {
    for (const read of [
      '(form: FormData | null) { return form?.get(1)',
      '(form: (FormData | undefined)) { return form?.get(1)',
      '({ form }: { form: FormData; id: string }) { return form.get(1)',
      '(q: Query) { return q.form.get(1)',
      '({ form: f }: Query) { return f.get(1)',
    ])
      expect(
        emit(`return 1\n}\ninterface Query { form: FormData }\nfunction read${read}`),
      ).toContain('fyrqo::js::get_or_null(')
    for (const read of [
      '(q: { form: string }) { return q.form.get(1)',
      '(q: FormData | string) { return q.get(1)',
    ])
      expect(refused(`return 1\n}\nfunction read${read}`)).toContain(
        '`.get()` is portable on a form',
      )
  })

  test('stops the build on another value', () => {
    expect(refused("return d.settings.get('a')")).toContain(
      'Read a field of an object as `o[name]`',
    )
  })
})

test('a member that every JavaScript value has stops the build', () => {
  for (const code of [
    'return d.constructor',
    "return d['constructor']",
    'return d.user.toString',
    'const { valueOf } = d; return valueOf',
    'return d.__proto__',
  ])
    expect(refused(code)).toContain('is there on every value in JavaScript')
  expect(refused('return { __proto__: d }')).toContain('sets the prototype')
  expect(emit('const __proto__ = d; return { __proto__ }')).toContain('"__proto__"')
})
