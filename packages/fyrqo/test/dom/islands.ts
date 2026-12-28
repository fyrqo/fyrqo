import './setup.ts'
import { afterAll, expect } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import { type RenderContext, renderToString, c as ssrCall } from '#server/runtime'

/*
 * Hydration against the real server output: each source is compiled for the server (ssr) and the
 * browser (dom), rendered to HTML inside its <fyrqo-island>, then hydrated by the test.
 */

export type Component = (props: Record<string, unknown>) => unknown

export interface Island {
  /** An element in the document holding the island's server HTML. */
  el: HTMLElement
  /** The browser module's island export. */
  Comp: Component
  /** What that module exports: its signals. */
  browser: Record<string, unknown>
  data: string
  html: string
}

let seq = 0

/** Compiles the islands of one test file into its own folder `.compiled-<name>`, removed after the file. */
export function islands(name: string) {
  const dir = join(import.meta.dir, `.compiled-${name}`)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  /** `others`: files next to it that it imports, by name. */
  async function load(
    source: string,
    mode: 'ssr' | 'dom',
    others: Record<string, string> = {},
  ): Promise<Record<string, Component>> {
    const folder = join(dir, `h${seq++}-${mode}`)
    for (const [file, text] of Object.entries({ ...others, 'island.tsx': source })) {
      const { code } = compile(text, file, {
        mode,
        id: `src/${file}`,
        domRuntime: '#dom',
        ssrRuntime: '#server/runtime',
      })
      await Bun.write(join(folder, file), code)
    }
    return import(join(folder, 'island.tsx'))
  }

  /**
   * Server-renders island `island` from `source` with `props`, and loads its browser module. `page`: the component
   * of the same source that renders the island, when the island is not the page itself.
   */
  async function serve(
    source: string,
    island: string,
    props: Record<string, unknown> = {},
    page = island,
    others: Record<string, string> = {},
  ): Promise<Island> {
    const server = await load(source, 'ssr', others)
    const browser = await load(source, 'dom', others)
    const ctx: RenderContext = { resolveIsland: () => '/island.js', islands: [], dev: false }
    const html = renderToString(() => ssrCall(server[page] as Component, props), ctx)
    const host = document.createElement('div')
    host.innerHTML = html
    const first = host.querySelector('fyrqo-island') as HTMLElement
    expect(first).not.toBeNull()
    // The island's server HTML in a plain element: the loader (loader.test.ts) must not take it.
    const el = document.createElement('x-island')
    el.innerHTML = first.innerHTML
    document.body.append(el)
    return {
      el,
      data: first.getAttribute('data-p') ?? '{}',
      Comp: browser[`__fi_${island}`] as Component,
      browser,
      html: el.innerHTML,
    }
  }

  return { load, serve }
}

/** Every node below `root`, in document order. */
export const nodes = (root: Node): Node[] => {
  const out: Node[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n)
  return out
}

/** Whether two lists hold the same nodes. Booleans, so a failure never diffs DOM objects. */
export const identical = (a: readonly Node[], b: readonly Node[]): boolean =>
  a.length === b.length && a.every((n, i) => n === b[i])

/** Names of the nodes removed while `fn` runs. */
export async function removals(root: Node, fn: () => void): Promise<string[]> {
  const removed: Node[] = []
  const observer = new MutationObserver((records) => {
    for (const r of records) removed.push(...r.removedNodes)
  })
  observer.observe(root, { childList: true, subtree: true })
  fn()
  await Promise.resolve()
  for (const r of observer.takeRecords()) removed.push(...r.removedNodes)
  observer.disconnect()
  return removed.map((n) => n.nodeName)
}

/** The reasons of the `fyrqo:mismatch` events on `el` from now on. */
export function mismatches(el: Element): string[] {
  const out: string[] = []
  el.addEventListener('fyrqo:mismatch', (e) => out.push(String((e as CustomEvent).detail)))
  return out
}

export const click = (el: Element | null | undefined): void => {
  el?.dispatchEvent(new Event('click', { bubbles: true }))
}

/** A double click: an event that the loader leaves to an island it has not started. */
export const press = (el: Element | null | undefined): void => {
  el?.dispatchEvent(new Event('dblclick', { bubbles: true }))
}
