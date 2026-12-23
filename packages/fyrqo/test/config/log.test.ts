/** What the log says of an error: `config/log.ts`. A server's whole log, on each host: `test/serve/logs.test.ts`. */
import { afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test'
import { logError, oneLine } from '#config/log'

let written: Mock<typeof console.error>
beforeEach(() => {
  written = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => written.mockRestore())

/** The lines of an entry, without the calls of the stacks. */
const lines = (error: unknown): string[] => {
  logError(null, 'it failed', error)
  return String(written.mock.lastCall?.[1])
    .split('\n')
    .filter((line) => !/^ +at /.test(line))
}

test('an error is one line, whatever its message holds', () => {
  expect(lines(new TypeError('a\nb\r\n\t\u001b[31mred\u0085\u2028'))).toEqual([
    'TypeError: a\\nb\\r\\n\\t\\u001b[31mred\\u0085\\u2028',
  ])
  // The name an error's class gives itself is not in the stack yet.
  const named = Object.assign(new Error('no'), { name: 'SessionError' })
  expect(lines(named)).toEqual(['SessionError: no'])
  expect(lines('text\n{}')).toEqual(['text\\n{}'])
  expect(lines({ status: 1 })).toEqual(['{"status":1}'])
  expect(lines(undefined)).toEqual(['undefined'])
  expect(oneLine('é 日本 {"a":1}')).toBe('é 日本 {"a":1}')
})

test('the errors behind it are named, and the list of them ends', () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  const reset = Object.assign(new Error('closed'), { code: 104, cause: 'the\nhost' })
  expect(
    lines(new Error('get failed', { cause: new AggregateError([refused, reset], 'both') })),
  ).toEqual([
    'Error: get failed',
    '  cause: AggregateError: both',
    '  error: Error: connect ECONNREFUSED',
    '  error: Error: closed (104)',
    '  cause: the\\nhost',
  ])
  const round = new Error('round')
  round.cause = round
  expect(lines(round)).toHaveLength(10)
  // Node gives the attempts of one connection no message of their own.
  expect(lines(Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }))).toEqual([
    'AggregateError (ECONNREFUSED)',
  ])
})

test('an error with odd fields is logged all the same', () => {
  const odd = (fields: object): Error => Object.assign(new Error('refused'), fields)
  const broken = (key: string): Error =>
    Object.defineProperty(new Error('refused'), key, {
      get() {
        throw new Error('gone')
      },
    })
  const { proxy: draft, revoke } = Proxy.revocable({}, {})
  revoke()
  for (const [error, line] of [
    [odd({ message: { en: 'No' }, code: 402 }), 'Error: {"en":"No"} (402)'],
    [odd({ message: undefined }), 'Error'],
    [odd({ name: Symbol('Payment') }), 'Error: refused'],
    [odd({ stack: ['one', 'two'] }), 'Error: refused'],
    [broken('message'), 'Error'],
    [broken('code'), 'Error: refused'],
    [broken('cause'), 'Error: refused'],
    [broken('errors'), 'Error: refused'],
    [draft, 'an object'],
  ] as const) {
    expect(lines(error)).toEqual([line])
    logError({ jsonLog: true, writeLine: (text: string) => void JSON.parse(text) }, 'it', error)
  }
  // The stack keeps the message an error was made with.
  const renamed = new Error('one\n    at \u001b[31mred')
  expect(String(renamed.stack)).toContain('\u001b')
  renamed.message = 'two'
  logError(null, 'it failed', renamed)
  expect(String(written.mock.lastCall?.[1])).not.toContain('\u001b')
})

test('a server whose log is JSON writes one line for it', () => {
  const entries: string[] = []
  const platform = {
    jsonLog: true,
    writeLine: (line: string, to: string) => entries.push(to, line),
  }
  logError(platform, 'route /a', new Error('a\nb', { cause: 'c' }), { requestId: '1', status: 500 })
  const [to, line = '', ...more] = entries
  expect([to, more, line.includes('\n'), written.mock.calls]).toEqual(['stderr', [], false, []])
  expect(JSON.parse(line)).toEqual({
    error: {
      at: expect.any(String),
      what: 'route /a',
      requestId: '1',
      status: 500,
      name: 'Error',
      message: 'a\nb',
      stack: expect.any(String),
      cause: { message: 'c' },
    },
  })
})
