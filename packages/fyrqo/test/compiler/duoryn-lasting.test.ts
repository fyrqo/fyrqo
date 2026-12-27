import { expect, test } from 'bun:test'
import { lastingIn } from '#compiler/duoryn'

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

private fn f_text(value: Float) -> Answer { return jsonAnswer(200, shown(value)) }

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

test('an endpoint that repeats nothing is over soon, whatever it is asked', () => {
  const lasts = lastingIn(CODE)
  for (const name of ['f_hello', 'f_sum', 'f_text']) expect(lasts(name), name).toBe(false)
})

test('one that repeats something, also through others, can take long', () => {
  const lasts = lastingIn(CODE)
  const all = ['each', 'range', 'while', 'calls', 'reads', 'self', 'one', 'other', 'duo']
  for (const name of all) expect(lasts(`f_${name}`), name).toBe(true)
  // Whichever is asked for first.
  expect(lastingIn(CODE)('f_other')).toBe(true)
})
