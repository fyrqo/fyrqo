import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isPublicAddress } from '../../src/server/public-address.ts'
import { mayBePublic } from '../../src/server/public-net.ts'

const cases = readFileSync(
  new URL('../../../../crates/fyrqo/tests/fixtures/addresses.txt', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'))

// `crates/fyrqo/tests/public_address.rs` reads the same cases.
test('an address is public or refused as on the Rust server', () => {
  expect(cases.length).toBeGreaterThan(100)
  const got = cases.map((line) => {
    const what = line.slice(line.indexOf(' ') + 1)
    const ok = what.includes('//') ? mayBePublic(new URL(what)) : isPublicAddress(what)
    return `${ok ? 'public' : 'refused'} ${what}`
  })
  expect(got).toEqual(cases)
})

test('what is no plain address is not public', () => {
  for (const text of ['', 'example.com', '8.8.8', '8.8.8.8:80', ' 8.8.8.8', '010.8.8.8'])
    expect(isPublicAddress(text), text).toBe(false)
  // With a zone, an address is one of this machine's own networks.
  for (const text of ['fe80::1%eth0', 'fe80::1%1', '2606:4700:4700::1111%eth0'])
    expect(isPublicAddress(text), text).toBe(false)
})
