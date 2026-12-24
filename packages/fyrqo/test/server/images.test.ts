import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import { scriptJson } from '#config/text'
import type { ImageSource } from '#image'
import type { PageModule } from '#router'
import { createHandler } from '../../src/server/index.ts'

let seq = 0
const out = join(import.meta.dir, '.compiled-images')
afterAll(() => rmSync(out, { recursive: true, force: true }))

// `<Image>` is TSX, compiled by the fyrqo build like any app component: here, by hand.
const component = join(out, 'image.ts')
beforeAll(async () => {
  const src = join(import.meta.dir, '..', '..', 'src', 'image')
  const { code } = compile(await Bun.file(join(src, 'image.tsx')).text(), 'image.tsx', {
    mode: 'ssr',
    id: 'image.tsx',
    ssrRuntime: join(import.meta.dir, '..', '..', 'src', 'server', 'runtime.ts'),
  })
  await Bun.write(component, code.replace("'./index.ts'", JSON.stringify(join(src, 'index.ts'))))
})

async function page(body: string, id = 'src/routes/+page.tsx'): Promise<PageModule> {
  const source = `import { Image } from ${scriptJson(component)}
import { Suspense, Await } from 'fyrqo'
const hero = ${scriptJson(hero)}
const logo = ${scriptJson(logo)}
${body}`
  const { code } = compile(source, 'page.tsx', {
    mode: 'ssr',
    id,
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(out, `p${seq++}.ts`)
  await Bun.write(file, code)
  return (await import(file)) as PageModule
}

const hero: ImageSource = {
  src: '/_fyrqo/img/hero.1.1280.jpg',
  width: 1280,
  height: 640,
  format: 'jpeg',
  files: {
    avif: { 640: '/_fyrqo/img/hero.1.640.avif', 1280: '/_fyrqo/img/hero.1.1280.avif' },
    jpeg: { 640: '/_fyrqo/img/hero.1.640.jpg', 1280: '/_fyrqo/img/hero.1.1280.jpg' },
  },
}
const logo: ImageSource = {
  src: '/_fyrqo/img/logo.1.svg',
  width: 120,
  height: 40,
  format: 'svg',
  files: {},
}

const manifest = { islands: { 'src/routes/+page.tsx': '/_fyrqo/page.js' }, loader: 'L()' }
const render = async (p: PageModule): Promise<string> =>
  (
    await createHandler({ routes: [{ id: '/', pattern: '/', page: p, layouts: [] }], manifest })(
      new Request('http://localhost/', { headers: { accept: 'text/html' } }),
    )
  ).text()

const imgs = (html: string): string[] => html.match(/<img [^>]*>/g) ?? []

describe('<Image> priority in server rendering', () => {
  test('the first large image gets fetchpriority="high"; the logo and later images stay lazy', async () => {
    const html = await render(
      await page(`export default function Page() {
        return <main><Image src={logo} alt="Logo" /><Image src={hero} alt="Hero" sizes="100vw" /><Image src={hero} alt="Later" /></main>
      }`),
    )
    const [a, b, c] = imgs(html)
    expect(a).toBe(
      '<img src="/_fyrqo/img/logo.1.svg" width="120" height="40" alt="Logo" loading="lazy" decoding="async">',
    )
    expect(b).toContain('alt="Hero" fetchpriority="high">')
    expect(b).not.toContain('loading=')
    expect(html).toContain(
      '<picture><source type="image/avif" srcset="/_fyrqo/img/hero.1.640.avif 640w, /_fyrqo/img/hero.1.1280.avif 1280w" sizes="100vw"><img src="/_fyrqo/img/hero.1.1280.jpg"',
    )
    expect(c).toContain(
      'sizes="auto, 100vw" width="1280" height="640" alt="Later" loading="lazy" decoding="async">',
    )
  })

  test('an explicit priority turns the automatic choice off for the images after it', async () => {
    const html = await render(
      await page(`export default function Page() {
        return <main><Image src={logo} alt="Logo" priority /><Image src={hero} alt="Hero" /></main>
      }`),
    )
    const [a, b] = imgs(html)
    expect(a).toContain('fetchpriority="high"')
    expect(b).toContain('loading="lazy"')
  })

  test('every document starts afresh', async () => {
    const p = await page(`export default function Page() {
      return <Image src={hero} alt="Hero" />
    }`)
    expect(await render(p)).toContain('fetchpriority="high"')
    expect(await render(p)).toContain('fetchpriority="high"')
  })

  test('images in a Suspense region never take it', async () => {
    const html = await render(
      await page(`export default function Page() {
        return <main><Suspense fallback="…"><Image src={hero} alt="In region" /></Suspense><Image src={hero} alt="After" /></main>
      }`),
    )
    const [a, b] = imgs(html)
    expect(a).toContain('alt="In region" loading="lazy"')
    expect(b).toContain('alt="After" fetchpriority="high"')
  })

  test('images in an island never take it (the browser renders them again)', async () => {
    const html = await render(
      await page(`export default function Page() {
        let n = 0
        return <button onClick={() => n++}><Image src={hero} alt="In island" /></button>
      }`),
    )
    expect(html).toContain('<fyrqo-island')
    expect(imgs(html)[0]).toContain('alt="In island" loading="lazy"')
  })
})
