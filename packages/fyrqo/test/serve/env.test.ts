import { afterEach, describe, expect, test } from 'bun:test'
import { createServer, missingEnv, missingEnvMessage } from '../../src/serve/index.ts'

const app = (): Response => new Response('ok')

// The same cases and message as the Rust server's `crates/fyrqo-server/tests/env.rs`.
describe('required server variables (RFC 0015)', () => {
  afterEach(() => {
    delete process.env.FYRQO_TEST_SET
    delete process.env.FYRQO_TEST_EMPTY_IN_PROCESS
  })

  test('a variable is missing when it is unset or empty, in the bindings and in the process', () => {
    process.env.FYRQO_TEST_SET = 'x'
    process.env.FYRQO_TEST_EMPTY_IN_PROCESS = ''
    expect(
      missingEnv({
        requiredEnv: [
          'FYRQO_TEST_SET',
          'FYRQO_TEST_BOUND',
          'FYRQO_TEST_EMPTY',
          'FYRQO_TEST_EMPTY_IN_PROCESS',
          'FYRQO_TEST_UNSET',
        ],
        env: { FYRQO_TEST_BOUND: 'x', FYRQO_TEST_EMPTY: '' },
      }),
    ).toEqual(['FYRQO_TEST_EMPTY', 'FYRQO_TEST_EMPTY_IN_PROCESS', 'FYRQO_TEST_UNSET'])
    expect(missingEnv({})).toEqual([])
  })

  test('the server refuses to start and names every missing variable', () => {
    expect(() =>
      createServer(app, { requiredEnv: ['FYRQO_TEST_DATABASE_URL', 'FYRQO_TEST_STRIPE_KEY'] }),
    ).toThrow(
      '[fyrqo] Missing required environment variables: FYRQO_TEST_DATABASE_URL, FYRQO_TEST_STRIPE_KEY. Set them where the server runs, or remove `required` from `env.server` in fyrqo.config.ts.',
    )
    expect(missingEnvMessage(['A'])).toContain('variables: A. Set them')
  })

  test('the server starts when they are set', async () => {
    process.env.FYRQO_TEST_SET = 'x'
    const server = createServer(app, {
      requiredEnv: ['FYRQO_TEST_SET', 'FYRQO_TEST_BOUND'],
      env: { FYRQO_TEST_BOUND: 'x' },
    })
    const response = await server.fetch(new Request('http://localhost/'))
    expect(await response.text()).toBe('ok')
  })
})
