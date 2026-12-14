import { expect, test } from 'bun:test'
import { CYCLONEDX_VERSION } from '../packages/fyrqo/src/cli/sbom.ts'
import { OPENAPI_VERSION } from '../packages/fyrqo/src/openapi/document.ts'
import { compareVersions, STANDARDS } from './standards.ts'

test('the OpenAPI version in code is the pinned one', () => {
  expect(STANDARDS.find((s) => s.name === 'OpenAPI')?.version).toBe(OPENAPI_VERSION)
})

test('the CycloneDX version of the SBOMs is the pinned one', () => {
  expect(STANDARDS.find((s) => s.name.startsWith('CycloneDX'))?.version).toBe(CYCLONEDX_VERSION)
})

test('versions compare numerically', () => {
  expect(compareVersions('3.10.0', '3.2.0')).toBeGreaterThan(0)
  expect(compareVersions('2020-12', '2019-09')).toBeGreaterThan(0)
  expect(compareVersions('3.2.0', '3.2.0')).toBe(0)
})
