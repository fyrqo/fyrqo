import { afterEach, describe, expect, test } from 'bun:test'
import { parseArgs, withDeployArgs } from '../../src/serve/args.ts'
import { clientAddress, readForwarded } from '../../src/serve/proxy.ts'

describe('Forwarded (RFC 7239) and X-Forwarded-*', () => {
  test('parses Forwarded with quotes, ports and IPv6', () => {
    const f = readForwarded(
      new Headers({
        forwarded:
          'for=192.0.2.60:4711;proto=HTTPS;host="app.example", for="[2001:db8::1]:80", for=10.0.0.1, bad',
      }),
    )
    // An element without an address keeps its place: proxies are counted by position.
    expect(f).toEqual({
      for: ['192.0.2.60', '2001:db8::1', '10.0.0.1', ''],
      proto: 'https',
      host: 'app.example',
    })
  })
  test('falls back to X-Forwarded-*', () => {
    const f = readForwarded(
      new Headers({
        'x-forwarded-for': '203.0.113.1, 10.0.0.2',
        'x-forwarded-proto': 'https, http',
        'x-forwarded-host': 'a.example',
      }),
    )
    expect(f).toEqual({ for: ['203.0.113.1', '10.0.0.2'], proto: 'https', host: 'a.example' })
    expect(readForwarded(new Headers())).toEqual({ for: [], proto: undefined, host: undefined })
  })
  test('client address by trust: off, any, or a hop count (spoof-resistant)', () => {
    const f = { for: ['6.6.6.6', '203.0.113.1', '10.0.0.2'], proto: undefined, host: undefined }
    expect(clientAddress(f, '127.0.0.1', false)).toBe('127.0.0.1')
    expect(clientAddress(f, '127.0.0.1', true)).toBe('6.6.6.6')
    expect(clientAddress(f, '127.0.0.1', 1)).toBe('10.0.0.2')
    expect(clientAddress(f, '127.0.0.1', 2)).toBe('203.0.113.1')
    expect(clientAddress(f, '127.0.0.1', 99)).toBe('6.6.6.6')
    expect(clientAddress({ ...f, for: [] }, '127.0.0.1', true)).toBe('127.0.0.1')
    expect(clientAddress({ ...f, for: ['203.0.113.1', ''] }, '127.0.0.1', 1)).toBeUndefined()
  })
})

describe('deploy args', () => {
  afterEach(() => {
    delete process.env.PORT
    delete process.env.HOST
  })
  test('--port, --host, --include, --exclude (also with =)', () => {
    expect(
      parseArgs([
        '--port',
        '8080',
        '--host=127.0.0.1',
        '--include',
        '/api',
        '--exclude=/api/x',
        'other',
      ]),
    ).toEqual({ port: 8080, host: '127.0.0.1', include: '/api', exclude: '/api/x' })
    expect(() => parseArgs(['--mode', 'api'])).toThrow('--mode is gone: --include <paths>')
    expect(() => parseArgs(['--host'])).toThrow('--host needs a value')
  })
  test('a port is a number in digits, as an option and as `PORT`; any other stops the server', () => {
    // The Rust server says the same (`crates/fyrqo-server/src/args.rs`).
    for (const given of ['x', '0x50', '1e3', '80.0', '-1', '+80', '65536']) {
      const why = `"${given}": a port is a whole number from 0 to 65535`
      expect(() => parseArgs([`--port=${given}`])).toThrow(`[fyrqo] invalid --port ${why}`)
      process.env.PORT = given
      expect(() => withDeployArgs({ port: 4000 })).toThrow(`[fyrqo] invalid PORT ${why}`)
      expect(withDeployArgs({}, ['--port', '80']).port).toBe(80)
    }
    // `set PORT=8080 && app` on Windows gives the space, too.
    process.env.PORT = '8080 '
    expect(withDeployArgs({ port: 4000 }).port).toBe(8080)
    process.env.PORT = ' '
    expect(withDeployArgs({ port: 4000 }).port).toBe(4000)
  })
  test('an option that nothing reads or that has no value stops the server; the app has its own after `--`', () => {
    for (const args of [
      ['--exclude', ''],
      ['--exclude='],
      ['--exclude', ' , '],
      ['--exclude', '--port'],
      ['--exclude'],
    ])
      expect(() => parseArgs(args), args.join(' ')).toThrow('[fyrqo] --exclude needs a value')
    // The Rust server says the same (`crates/fyrqo-server/src/args.rs`).
    expect(() => parseArgs(['--exlude=/admin'])).toThrow(
      "[fyrqo] unknown option --exlude: a server reads --port, --host, --include, --exclude, --workers, --usage and --jobs. What follows `--` is the app's own.",
    )
    expect(() => parseArgs(['-p', '80'])).toThrow('unknown option -p:')
    expect(parseArgs(['--exclude', '/a=b', '-5', '--exclude=/c=d', '--', '--own'])).toEqual({
      exclude: '/a=b,/c=d',
    })
  })
  test('an option of the server after `--` stops it: a package manager may have written the `--`', () => {
    const options = '--port --host --include --exclude=/admin --workers --usage --jobs'.split(' ')
    for (const late of options)
      expect(() => parseArgs(['--port', '80', '--', '--own', late, 'x']), late).toThrow(
        `[fyrqo] ${late.split('=')[0]} stands after \`--\`, where only the app's own options go: write it before the \`--\``,
      )
    expect(parseArgs(['--', '--own', '--port-of-mine=1', 'port'])).toEqual({})
  })
  test('flags beat env, env beats options, options beat defaults; --include becomes an env binding', () => {
    expect(withDeployArgs({})).toMatchObject({ port: 3000, host: '0.0.0.0' })
    expect(withDeployArgs({ port: 4000, host: 'h' })).toMatchObject({ port: 4000, host: 'h' })
    process.env.PORT = '5000'
    process.env.HOST = 'e'
    expect(withDeployArgs({ port: 4000, host: 'h' })).toMatchObject({ port: 5000, host: 'e' })
    // Empty is not set: the address of the options stays.
    process.env.PORT = ''
    process.env.HOST = ''
    expect(withDeployArgs({ port: 4000, host: 'h' })).toMatchObject({ port: 4000, host: 'h' })
    expect(withDeployArgs({ listen: ['a:1', 'b:2'] }).addresses).toHaveLength(2)
    const o = withDeployArgs({ port: 4000, env: { A: 1 } }, ['--port', '6000', '--include', '/api'])
    expect(o.port).toBe(6000)
    expect(o.env).toEqual({ A: 1, FYRQO_ROUTES_INCLUDE: '/api' })
  })
})
