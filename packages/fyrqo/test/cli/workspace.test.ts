import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateRoute } from '../../src/cli/project.ts'
import { contractMember, syncWorkspace } from '../../src/cli/workspace.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterEach(remove)
const contracts = '{"name":"@local/contracts","fyrqo":{"contracts":true}}'
const workspace = () =>
  create({
    'package.json': JSON.stringify({
      workspaces: { packages: ['apps/*', 'packages/**', '!packages/{exclude,old}'] },
    }),
    'apps/site/package.json': '{"name":"web"}',
    'apps/site/fyrqo.config.ts':
      'export default {create:{contractsPackage:"@local/contracts",types:"contracts"}}',
    'packages/owned/package.json': contracts,
    'packages/exclude/package.json': contracts,
    'packages/old/package.json': contracts,
    'packages/node_modules/foreign/package.json': contracts,
    'packages/nested/dist/package.json': contracts,
  })

test('generators only write to the unique local contracts package of a workspace member', async () => {
  const root = workspace()
  const foreign = create({ 'package.json': contracts })
  symlinkSync(foreign, join(root, 'packages/foreign'), 'dir')
  const app = join(root, 'apps/site')
  expect(contractMember(app, '@local/contracts')).toBe(join(root, 'packages/owned'))
  await generateRoute(app, 'route', '/tasks', false)
  expect(existsSync(join(root, 'packages/owned/src/tasks/contract.ts'))).toBe(true)
  expect(existsSync(join(foreign, 'src'))).toBe(false)
  expect(() => contractMember(join(root, 'other'), '@local/contracts')).toThrow('unique workspace')
  mkdirSync(join(root, 'packages/second'))
  writeFileSync(join(root, 'packages/second/package.json'), contracts)
  await expect(generateRoute(app, 'route', '/second', false)).rejects.toThrow('unique workspace')
})

test('sync rejects escaped workspace globs and linked destinations', async () => {
  const invalid = create({ 'package.json': '{"workspaces":["../outside"]}' })
  await expect(syncWorkspace(invalid)).rejects.toThrow('Invalid workspace')
  const root = workspace()
  const elsewhere = create({})
  symlinkSync(elsewhere, join(root, 'packages/owned/.fyrqo'), 'dir')
  await expect(syncWorkspace(root)).rejects.toThrow('symlink')
  expect(existsSync(join(elsewhere, 'types'))).toBe(false)
})

test('workspace sync skips opted-out projects and leaves unrelated packages alone', async () => {
  const root = create({
    'package.json': '{"workspaces":["apps/*"]}',
    'apps/skip/package.json': '{"name":"skip"}',
    'apps/skip/fyrqo.config.ts': 'export default {types:{workspace:false}}',
    'apps/other/package.json': '{"name":"other"}',
  })
  await syncWorkspace(root)
  for (const name of ['skip', 'other'])
    expect(existsSync(join(root, 'apps', name, '.fyrqo'))).toBe(false)
}, 15000)
