/**
 * Samples of the guide that take something from a visitor, run as they are printed: a reader copies them into an app,
 * so what they store and what they answer has to be safe as it stands.
 */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryFiles } from '../packages/fyrqo/src/cli/testing/context.ts'
import type { RouteDef } from '../packages/fyrqo/src/router/index.ts'
import { createHandler } from '../packages/fyrqo/src/server/index.ts'

const work = mkdtempSync(join(tmpdir(), 'fyrqo-guide-samples-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

/** The endpoint printed under `title` on a page of the guide, imported from a file of its own. */
async function printed(page: string, title: string): Promise<NonNullable<RouteDef['endpoint']>> {
  const text = readFileSync(join(import.meta.dir, '..', 'docs', 'guide', `${page}.md`), 'utf8')
  const code = text.split(`title="${title}"\n`)[1]?.split('\n```')[0]
  if (!code) throw new Error(`${page}.md has no sample ${title}`)
  const file = join(work, `${page}.ts`)
  await Bun.write(file, code)
  return import(file)
}

/** An app with the storage page's avatar endpoint. `x-user` stands in for a sign-in: `handle` puts it in `locals`. */
async function avatars() {
  const files = memoryFiles()
  const pattern = '/api/avatar/[user]'
  const endpoint = await printed('storage', 'src/routes/api/avatar/[user]/+server.ts')
  const app = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [{ id: pattern, pattern, layouts: [], endpoint }],
    hooks: {
      drivers: { files },
      handle: ({ ctx, resolve }) => {
        const id = ctx.request.headers.get('x-user')
        if (id) ctx.locals.user = { id }
        return resolve(ctx)
      },
    },
  })
  const send = async (method: string, headers: Record<string, string> = {}, body?: string) =>
    app(
      new Request('http://localhost/api/avatar/ann', {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
      }),
    )
  return { files, send }
}

const PAGE = '<!doctype html><script>document.title = "ran"</script>'
const ann = { 'x-user': 'ann' }

test('the avatar endpoint takes a picture from the person it belongs to only', async () => {
  const { files, send } = await avatars()
  const png = { 'content-type': 'image/png' }
  expect((await send('PUT', png, 'png')).status).toBe(403)
  expect((await send('PUT', { ...png, 'x-user': 'ben' }, 'png')).status).toBe(403)
  expect(await files.list()).toEqual([])
  expect((await send('PUT', { ...png, ...ann }, 'png')).status).toBe(204)
  const picture = await send('GET')
  expect(await picture.text()).toBe('png')
  expect(picture.headers.get('content-type')).toBe('image/png')
})

test('the avatar endpoint never answers a page: not by its type, nor by what the bytes look like', async () => {
  const { files, send } = await avatars()
  for (const type of [
    'text/html',
    'image/svg+xml',
    'text/javascript',
    'image/png, text/html',
    '',
  ]) {
    expect((await send('PUT', { ...ann, 'content-type': type }, PAGE)).status).toBe(415)
    expect((await send('GET')).status).toBe(404)
  }
  // Markup sent as a picture stays a picture for the browser.
  expect((await send('PUT', { ...ann, 'content-type': 'image/png' }, PAGE)).status).toBe(204)
  const answer = await send('GET')
  expect(answer.headers.get('content-type')).toBe('image/png')
  expect(answer.headers.get('x-content-type-options')).toBe('nosniff')
  // A page that other code left under the same key is not sent either.
  await files.put('avatars/ann', PAGE, { type: 'text/html' })
  expect((await send('GET')).status).toBe(404)
})
