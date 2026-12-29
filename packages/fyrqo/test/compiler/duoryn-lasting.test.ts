import { expect, test } from 'bun:test'
import { lastingIn, waitingIn } from '#compiler/duoryn'

const CODE = `private record Line { count: Float }

private const c_all: List<Int> = made()

fn made() -> List<Int> { return numbers.map(n => n + 1) }

private fn f_hello(asked: Asked) -> Result<Answer> uses @needs@ {
    return Ok(jsonAnswer(200, "for { while x => made() }"))
}

private fn f_sum(asked: Asked, lines: List<Line>) -> Result<Answer> uses @needs@ {
    var total = 0.0
    for line in lines { total += line.count * 2.0 }
    return Ok(f_text(total))
}

private fn f_text(value: Float) -> Answer { return jsonAnswer(200, js_number(value)) }

private fn f_each(lines: List<Line>) -> Int {
    for line in lines { let _ = f_text(line.count) }
    return 0
}

private fn f_range(n: Int) -> Int {
    for i in 0..n { total += i }
    return total
}

private fn f_while() -> Int { while true { } }

private fn f_calls() -> Int { return f_while() }

private fn f_reads() -> Int { return c_all.len }

private fn f_self(n: Int) -> Int { return if n == 0 { 0 } else { f_self(n - 1) } }

private fn f_one() -> Int { return f_other() }

private fn f_other() -> Int { return f_one() }

private fn f_duo() -> Result<Float> { return d0_primes(2.0) }
`

const endless = (body: string): boolean =>
  lastingIn(`private fn f_it(asked: Asked, xs: List<Text>, x: Text) -> Result<Answer> uses @needs@ {
    ${body}
}

private fn f_twice(x: Text) -> Text { return x + "for { while" }
${Array.from({ length: 30 }, (_, i) => `\nprivate fn f_step${i}(x: Text) -> Text { return ${i ? `f_step${i - 1}(f_step${i - 1}(x))` : 'x'} }`).join('\n')}`)(
    'f_it',
  )

test('an endpoint that repeats nothing is over soon, whatever it is asked', () => {
  const lasts = lastingIn(CODE)
  for (const name of ['f_hello', 'f_text']) expect(lasts(name), name).toBe(false)
  for (const body of [
    'return Ok(jsonAnswer(200, "{" + ["\\"a\\":" + toJson(x), js_json(2.0)].join(",") + "}"))',
    'let y = (match askedQuery("a") { Some(_v) { _v } None { None<Text>().getOr("") } })',
    'if (1.0 * (2.0 + 3.0)) == 5.0 { return Ok(textAnswer(200, f_twice(f_twice(x)))) }',
  ])
    expect(endless(body), body).toBe(false)
})

test('whatever is not surely short can take long', () => {
  const lasts = lastingIn(CODE)
  const all = ['sum', 'each', 'range', 'while', 'calls', 'reads', 'self', 'one', 'other', 'duo']
  for (const name of [...all.map((of) => `f_${of}`), 'f_unknown'])
    expect(lasts(name), name).toBe(true)
  // Whichever is asked for first.
  expect(lastingIn(CODE)('f_other')).toBe(true)
  for (const body of [
    'var y = x for i in xs { y = y + y }',
    'return xs.map(i => i)',
    'return xs.map(f_twice)',
    'return xs.sorted()',
    'return x.repeat(1000000).repeat(1000000)',
    'return x.contains(x)',
    'return x.replace("a", "b")',
    'return regex("(a+)+$").matches(x)',
    'return fetched(x)',
    'return fetched<Text>(x)',
    'return fetched (x)',
    'return (xs[0])(x)',
    'return js_remainder(5.0, 3.0)',
    'return f_step29(x)',
  ])
    expect(endless(body), body).toBe(true)
})

test('only a call to another server or into a `.duo` file waits, also through others', () => {
  const waits = waitingIn(`${CODE}
private fn f_far() -> Result<Float> { return f_near() }

private fn f_near() -> Result<Float> { match f_duo() { Ok(x) { return Ok(x) } Err(e) { return Err(e) } } }

private fn f_out() -> Result<Received> { return callOut(CALLS, "GET", "http://a.example/", [], [], None, true) }

private fn f_says() -> Text { return "callOut(CALLS) d0_primes(2.0)" }
`)
  for (const name of ['f_duo', 'f_far', 'f_near', 'f_out']) expect(waits(name), name).toBe(true)
  for (const name of ['f_hello', 'f_while', 'f_one', 'f_says', 'f_unknown'])
    expect(waits(name), name).toBe(false)
})
