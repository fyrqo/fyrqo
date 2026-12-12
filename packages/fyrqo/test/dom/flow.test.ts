import './setup.ts'
import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import { render } from '../../src/dom/index.ts'

/*
 * The control-flow components and `<Image>` in compiled TSX, mounted, with the signals changed afterwards: what
 * the GPT audit of 2026-12-12 drove in three browsers (findings 73 to 77).
 */

let seq = 0
const dir = join(import.meta.dir, '.compiled-flow')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

type Module = Record<string, unknown>
type Component = (props: Record<string, unknown>) => unknown

/** `fyrqo/image`'s component compiled for `mode`, as the build compiles it, next to the test modules. */
async function imageModule(mode: 'ssr' | 'dom'): Promise<string> {
  const src = join(import.meta.dir, '../../src/image/image.tsx')
  const { code } = compile(await Bun.file(src).text(), src, {
    mode,
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(dir, `image-${mode}.ts`)
  await Bun.write(file, code.replace("'./index.ts'", JSON.stringify(join(src, '../index.ts'))))
  return file
}

async function load(source: string, mode: 'ssr' | 'dom' = 'dom'): Promise<Module> {
  const image = await imageModule(mode)
  const { code } = compile(source.replace('fyrqo/image', image), 'island.tsx', {
    mode,
    id: 'src/island.tsx',
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(dir, `f${seq++}-${mode}-${Bun.hash(code)}.ts`)
  await Bun.write(file, code)
  return import(file)
}

/** Mounts `name` from compiled `source` into a fresh element in the document. */
async function mount(source: string, name: string): Promise<{ el: HTMLElement; m: Module }> {
  const m = await load(source)
  const el = document.createElement('div')
  document.body.append(el)
  render(() => (m[name] as Component)({}), el)
  return { el, m }
}

const click = (el: Element | null | undefined): void => {
  el?.dispatchEvent(new Event('click', { bubbles: true }))
}

describe('Show (finding 73)', () => {
  test('the label and the action follow the account, straight from one to the next', async () => {
    const { el, m } = await mount(
      `import { Show, signal } from 'fyrqo'
export const user = signal<{ name: string } | null>({ name: 'Ada' })
export const chosen: string[] = []
export function Account() {
  return (
    <div>
      <Show when={user.value} fallback="guest">
        {(u) => <button onClick={() => chosen.push(u.name)}>{u.name}</button>}
      </Show>
    </div>
  )
}`,
      'Account',
    )
    const user = m.user as { value: { name: string } | null }
    const chosen = m.chosen as string[]
    expect(el.textContent).toBe('Ada')
    user.value = { name: 'Bea' }
    // Before: the label stayed "Ada" and the click chose Ada.
    expect(el.textContent).toBe('Bea')
    click(el.querySelector('button'))
    expect(chosen).toEqual(['Bea'])
    user.value = null
    expect(el.textContent).toBe('guest')
    user.value = { name: 'Cy' }
    click(el.querySelector('button'))
    expect(chosen).toEqual(['Bea', 'Cy'])
  })
})
