import { expect, test } from 'bun:test'
import { serviceName } from '../../../src/adapters/utils/names.ts'

test("serviceName: the app's name, then the service's, as hosts allow it", () => {
  expect(serviceName('shop', 'web')).toBe('shop-web')
  expect(serviceName('shop', 'Admin_Area')).toBe('shop-admin-area')
})

test("serviceName: a name that is too long loses the app's end, never the service's", () => {
  const app = `${'a'.repeat(57)}--${'b'.repeat(10)}`
  expect(serviceName(app, 'web')).toBe(`${'a'.repeat(57)}-web`)
  expect(serviceName(app, 'api')).toBe(`${'a'.repeat(57)}-api`)
  expect(serviceName('shop', 's'.repeat(62))).toBe('s'.repeat(62))
  expect(serviceName('shop', 's'.repeat(80))).toBe('s'.repeat(63))
})
