import { expect, test } from 'bun:test'
import { OPENAPI_VERSION } from '../packages/fyrqo/src/openapi/document.ts'
import { compareVersions, STANDARDS } from './standards.ts'

test('the OpenAPI version in code is the pinned one', () => {
  expect(STANDARDS.find((s) => s.name === 'OpenAPI')?.version).toBe(OPENAPI_VERSION)
})

test('versions compare numerically', () => {
  expect(compareVersions('3.10.0', '3.2.0')).toBeGreaterThan(0)
  expect(compareVersions('2020-12', '2019-09')).toBeGreaterThan(0)
  expect(compareVersions('3.2.0', '3.2.0')).toBe(0)
})
