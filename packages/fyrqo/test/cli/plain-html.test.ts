import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plainHtml, refusedHtml } from '../../src/cli/trusted-types.ts'
import { securityRule } from '../../src/config/headers.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-plain-html-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const lines = (code: string) => plainHtml('a.tsx', code).map(({ line, what }) => `${line} ${what}`)

test('a string that is written as HTML is found where it is surely one', () => {
  expect(
    lines(`const icon = '<svg/>'
export const a = (el: Element) => { el.innerHTML = icon }
export const b = (el: Element, n: number) => { el.outerHTML = \`<b>\${n}</b>\` }
export const c = (el: Element, html: string) => el.insertAdjacentHTML('beforeend', html)
export const d = (el: HTMLIFrameElement, x: unknown) => { el.srcdoc = '<p>' + x }
export function e(el: Element) { el.innerHTML = '' }
export const f = <g innerHTML={icon} />`),
  ).toEqual([
    '2 innerHTML',
    '3 outerHTML',
    '4 insertAdjacentHTML()',
    '5 srcdoc',
    '6 innerHTML',
    '7 innerHTML',
  ])
})

test('what a policy can have made is left alone, and so is reading', () => {
  expect(
    lines(`import { drawing } from './drawing.ts'
const made = policy.createHTML('<svg/>')
export const a = (el: Element) => { el.innerHTML = drawing('<svg/>') }
export const b = (el: Element) => { el.innerHTML = made }
export const c = (el: Element, html: TrustedHTML) => { el.innerHTML = html }
export const d = (el: Element) => el.innerHTML + el.textContent
export const e = (el: Element) => { el.textContent = '<b>' }
export const f = <p innerHTML={'<b>x</b>'} />
export const g = <p innerHTML="<b>x</b>" />
export const h = (p: { html: string }) => <p innerHTML={p.html} />`),
  ).toEqual([])
})

test('the build names the places when the policy asks for Trusted Types', () => {
  const file = join(root, 'Drawing.tsx')
  writeFileSync(file, `export const draw = (el: Element) => {\n  el.innerHTML = '<svg/>'\n}\n`)
  const built = (security: Parameters<typeof securityRule>[0]) => ({
    clientDir: root,
    clientInputs: [
      file,
      join(root, 'fyrqo-elements-1.js'),
      join(root, 'node_modules/lib/a.js'),
      join(root, '../elsewhere.ts'),
    ],
    fileHeaders: [securityRule(security, 'production', [])],
    head: '',
    sizes: [],
  })
  expect(refusedHtml(root, built({ preset: 'strict' }))).toContain('Drawing.tsx:2: innerHTML')
  expect(refusedHtml(root, built({ csp: true }))).toBeUndefined()
  // A policy that only reports refuses nothing.
  expect(refusedHtml(root, built({ preset: 'strict', cspReportOnly: true }))).toBeUndefined()
})
