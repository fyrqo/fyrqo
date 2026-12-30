import { expect, test } from 'bun:test'
import { ASIDE_ANSWERS, ASIDE_LATE, ASIDE_LONG } from '#config/defaults-hosts'
import { CallsApart, Holding, SAID } from '#serve/beside-long'
import { Timed } from '#serve/timed'

const FRAME = Buffer.from('x')

/** A process apart whose clock the test moves, and what it has said and run. */
function apart() {
  let now = 0
  const said: [number, string[]][] = []
  const ran: number[] = []
  const calls = new CallsApart(
    new Timed(
      () => now * 1000,
      () => {},
    ),
    (call) => {
      ran.push(call)
      calls.began(call, `f${call}`)
    },
    (what, ids) => said.push([what, [...ids]]),
  )
  /** Ends `call` after `ms` of the processor, and lets the next ones begin. */
  const end = async (call: number, ms: number, id = `f${call}`): Promise<void> => {
    now += ms
    await Bun.sleep(ms > 0 ? ms : 1)
    calls.ended(call, id)
    await Bun.sleep(0)
  }
  return { calls, said, ran, end }
}

test('a process that was held names the calls that were there', () => {
  const said: [number, string[]][] = []
  const holding = new Holding((what, ids) => said.push([what, [...ids]]))
  holding.looked(ASIDE_LATE + 1)
  expect(said).toEqual([])
  holding.began(1, 'a')
  holding.began(2, 'a')
  holding.began(3, 'b')
  holding.ended(1, 'a')
  holding.ended(3, 'b')
  holding.looked(ASIDE_LATE)
  expect(said).toEqual([])
  // `b` ended before the look, and is not suspected any more.
  holding.looked(ASIDE_LATE + 1)
  expect(said).toEqual([[SAID.HELD, ['a']]])
  holding.ended(2, 'a')
  holding.looked(ASIDE_LATE + 1)
  holding.looked(ASIDE_LATE + 1)
  expect(said).toEqual([
    [SAID.HELD, ['a']],
    [SAID.HELD, ['a']],
  ])
})

test('a trial runs alone, and says whether its function is long', async () => {
  const { calls, said, ran, end } = apart()
  calls.take(1, FRAME, false)
  await Bun.sleep(0)
  calls.take(2, FRAME, true)
  calls.take(2, FRAME, false)
  calls.take(3, FRAME, false)
  await Bun.sleep(0)
  expect(ran).toEqual([1])
  await end(1, 0)
  // Both frames of the trial, and nothing else beside it.
  expect(ran).toEqual([1, 2, 2])
  await end(2, ASIDE_LONG + 5)
  expect(ran).toEqual([1, 2, 2, 3])
  calls.take(4, FRAME, true)
  await end(3, 0)
  await end(4, 0)
  expect(said).toEqual([
    [SAID.LONG, ['f2']],
    [SAID.QUICK, ['f4']],
  ])
})

test('a function that is quick many times in a row goes back', async () => {
  const { calls, said, end } = apart()
  const once = async (call: number, ms: number): Promise<void> => {
    calls.take(call, FRAME, false)
    await Bun.sleep(0)
    await end(call, ms, 'f')
  }
  let call = 0
  for (let i = 1; i < ASIDE_ANSWERS; i++) await once(++call, 0)
  // A long one between them, and it counts from the beginning.
  await once(++call, ASIDE_LONG + 5)
  for (let i = 1; i < ASIDE_ANSWERS; i++) await once(++call, 0)
  expect(said).toEqual([])
  await once(++call, 0)
  expect(said).toEqual([[SAID.QUICK, ['f']]])
})

test('a frame of a call that is over runs, and holds up nobody', async () => {
  const said: number[] = []
  const ran: number[] = []
  const calls = new CallsApart(
    new Timed(
      () => 0,
      () => {},
    ),
    (call) => ran.push(call),
    (what) => said.push(what),
  )
  calls.take(1, FRAME, true)
  calls.take(2, FRAME, true)
  await Bun.sleep(1)
  expect(ran).toEqual([1, 2])
  expect(said).toEqual([])
})
