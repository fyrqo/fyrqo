/**
 * Browser code injected by `fyrqo dev` (never in production builds): live updates over a WebSocket, and an
 * overlay that shows build errors, uncaught errors and failed islands.
 *
 * A change updates open pages in place, with the client router's morph: what did not change stays as it is
 * (scroll, focus, what was typed, open details), islands whose code and props are the same keep their state,
 * and stores keep their values. A CSS-only change swaps the stylesheets and touches nothing else. A config
 * change, a store's new code, a lost connection or a failed update reloads the page.
 */

import { DEV_SIGNALS } from '#compiler'
import { STORES_KEY } from '#config/keys'
import { scriptJson } from '#config/text'
import { REFUSED, watchPolicy } from './dev-policy.ts'
import { liveSignals } from './dev-signals.ts'
import { mapStack, STACK_PATH } from './dev-stack.ts'
export const RELOAD_PATH = '/__fyrqo/reload'
/** Whose updates a page wants, where several services share the dev port. */
export const SERVICE_PARAM = 'service'
/** The page morph, served by the dev server for in-place updates. */
export const MORPH_PATH = '/__fyrqo/morph.js'

/** Bundle the shared morph implementation once, on the dev server's first request. */
export async function buildMorph(): Promise<string> {
  const out = await Bun.build({
    entrypoints: [Bun.resolveSync('#dom/morph', import.meta.dir)],
    target: 'browser',
    format: 'esm',
    throw: false,
  })
  return (await out.outputs[0]?.text()) ?? ''
}

/** What open pages do after a rebuild. */
export type DevChange = 'css' | 'update' | 'reload'

interface SheetSwap {
  from: string
  to: string
}

interface Morph {
  morph: (current: Element, next: Element) => void
  mergeHead: (next: Document) => void
  remember: () => void
}

/**
 * Match route segments without executing expressions from a live update. Optional
 * segments can advance or stay put. Merge their possible positions on every step.
 */
export function updatesPage(pattern: string, pathname: string): boolean {
  const path = pathname.split('/').filter(Boolean)
  let positions = new Set([0])
  for (const part of pattern.split('/').filter(Boolean)) {
    const rest = /^\[\.\.\.\w+\]$/.test(part)
    const optional = /^\[\[\w+\]\]$/.test(part)
    const dynamic = optional || /^\[\w+\]$/.test(part)
    const next = new Set<number>()
    for (const i of positions) {
      if (rest) {
        for (let j = i; j <= path.length && !next.has(j); j++) next.add(j)
      } else {
        if (optional) next.add(i)
        if (i < path.length && (dynamic || part === path[i])) next.add(i + 1)
      }
    }
    if (!next.size) return false
    positions = next
  }
  return positions.has(path.length)
}

// Sent as source (`client.toString()`): it sees only its arguments, so the stores' key comes as its name.
const client = (
  reloadPath: string,
  morphPath: string,
  initial: string | null,
  storesKey: string,
  matches: typeof updatesPage,
  signalsKey: string,
  original: typeof mapStack,
  stackPath: string,
  refused: string,
): void => {
  const css = `:host{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgb(10 8 6/.72);backdrop-filter:blur(6px);font:14px/1.5 ui-sans-serif,system-ui,sans-serif;color:#f6efe9}
.box{inline-size:min(100% - 2rem,56rem);max-block-size:calc(100% - 2rem);overflow:auto;background:#1b1512;border:1px solid #ff6a0055;border-top:4px solid #ff6a00;border-radius:12px;padding:1.25rem 1.5rem;box-shadow:0 30px 80px #000a}
header{display:flex;gap:1rem;align-items:center;justify-content:space-between}
h2{margin:0;font-size:15px;color:#ff8a3d;letter-spacing:.02em}
p{margin:.75rem 0;font-size:16px;font-weight:600;white-space:pre-wrap}
pre{margin:0;padding:1rem;background:#0f0c0a;border-radius:8px;overflow:auto;font:12.5px/1.6 ui-monospace,monospace;color:#d8cfc8}
button{font:inherit;color:inherit;background:#ffffff14;border:1px solid #ffffff26;border-radius:8px;padding:.25rem .75rem;cursor:pointer}
small{display:block;margin-top:.75rem;color:#a79a90}`
  let host: HTMLElement | null = null
  let mapping: AbortController | undefined
  const close = (): void => {
    mapping?.abort()
    mapping = undefined
    host?.remove()
    host = null
  }
  const show = (title: string, message: string, stack = ''): void => {
    close()
    host = document.createElement('fyrqo-dev-overlay')
    const root = host.attachShadow({ mode: 'open' })
    const clean = (text: string) => text.replaceAll(location.origin, '').replace(/\?[^:\s)]*/g, '')
    root.innerHTML = `<style>${css}</style><div class="box" role="alertdialog"><header><h2></h2><button type="button">Close (Esc)</button></header><p></p><pre></pre><small>Fix the code and save: the page updates on its own.</small></div>`
    root.querySelector('.box')?.setAttribute('aria-label', title)
    ;(root.querySelector('h2') as HTMLElement).textContent = title
    ;(root.querySelector('p') as HTMLElement).textContent = message
    const pre = root.querySelector('pre') as HTMLElement
    if (stack.trim()) {
      pre.textContent = clean(stack)
      mapping = new AbortController()
      const { signal } = mapping
      void original(stack, stackPath, signal)
        .then((text) => {
          if (!signal.aborted) pre.textContent = clean(text)
        })
        .catch(() => {})
    } else pre.remove()
    root.querySelector('button')?.addEventListener('click', close)
    host.addEventListener('click', (e) => {
      if (e.target === host) close()
    })
    document.documentElement.append(host)
  }
  addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape') close()
  })
  const describe = (error: unknown): [string, string] =>
    error instanceof Error ? [error.message, error.stack ?? ''] : [String(error), '']
  addEventListener('error', (e) => {
    const ev = e as ErrorEvent
    show('Uncaught error', ...describe(ev.error ?? ev.message))
  })
  addEventListener('unhandledrejection', (e) =>
    show('Unhandled promise rejection', ...describe((e as PromiseRejectionEvent).reason)),
  )
  addEventListener('fyrqo:island-error', (e) => {
    const island = (e.target as HTMLElement).dataset
    const [message, stack] = describe((e as CustomEvent).detail)
    show(`Island <${island.e}> failed to load`, message, `${island.c ?? ''}\n\n${stack}`)
  })
  // What did not match in the server HTML of an island was drawn again: worth knowing, not an error.
  addEventListener('fyrqo:mismatch', (e) => {
    const island = (e.target as HTMLElement).dataset
    console.warn(
      `[fyrqo] island <${island.e}> did not match its server HTML, so what differs was drawn again (there entrance animations replay, and focus and typed text are lost). Make the server and browser render the same structure.`,
      (e as CustomEvent).detail,
    )
  })
  // What the Content-Security-Policy of the build would refuse (`dev-policy.ts`), also before this script ran.
  const refusal = ([message, at]: [string, string]) => show('Refused in the build', message, at)
  addEventListener(refused, (e) => {
    if (!(e instanceof CustomEvent)) return
    e.preventDefault()
    refusal(e.detail)
  })
  const [earlier] = Reflect.get(globalThis, Symbol.for(refused)) ?? []
  if (earlier) refusal(earlier)
  if (initial) show('Build error', initial)
  // Reloads keep your place: the client router turns off the browser's own scroll restoration.
  const KEY = 'fyrqo:dev-scroll'
  const reload = (): void => {
    sessionStorage.setItem(KEY, JSON.stringify([location.href, scrollX, scrollY]))
    location.reload()
  }
  const saved = sessionStorage.getItem(KEY)
  sessionStorage.removeItem(KEY)
  if (saved) {
    const [href, x, y] = JSON.parse(saved) as [string, number, number]
    if (href === location.href) {
      const restore = (): void => scrollTo({ left: x, top: y, behavior: 'instant' })
      restore()
      // Again once images and fonts have settled the layout.
      if (document.readyState !== 'complete') addEventListener('load', restore, { once: true })
    }
  }
  // Loaded now, so it notes what the server sent before the visitor changes anything.
  const morphing = import(morphPath).then((m: Morph) => {
    m.remember()
    return m
  })
  const registry = (): { stores?: Map<string, unknown>; serverState?: unknown } | undefined =>
    Reflect.get(globalThis, Symbol.for(storesKey))
  // A sheet of the page, as the client router tells it from one that another script added (`dom/morph.ts`).
  const own = (sheet: Element): boolean => Reflect.set(sheet, '$$page', document.head)
  let queue = Promise.resolve()
  const update = async (kind: 'css' | 'update', swap?: SheetSwap): Promise<void> => {
    const updated = () => dispatchEvent(new CustomEvent('fyrqo:dev-update', { detail: { kind } }))
    // An ordinary linked stylesheet change never needs to re-run the page loader.
    if (kind === 'css' && swap) {
      // A preceding page update may already have picked up this sheet.
      const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')]
      if (links.some((el) => el.href === location.origin + swap.to && !el.integrity && el.sheet)) {
        close()
        updated()
        return
      }
      const old = links.find((el) => el.href === location.origin + swap.from && !el.integrity)
      const next = old?.cloneNode()
      if (old && next instanceof HTMLLinkElement) {
        // Only a sibling emitted by the CSS builder can replace the existing sheet.
        const target = new URL(swap.to, location.origin)
        if (target.origin !== location.origin || target.href !== location.origin + swap.to) return
        const file = /\/styles-[a-z0-9]{1,8}\.css$/
        if (
          !file.test(swap.to) ||
          !file.test(swap.from) ||
          swap.to.replace(file, '') !== swap.from.replace(file, '')
        )
          return
        next.href = target.href
        own(next)
        const ready = new Promise<boolean>((resolve) => {
          next.onload = () => resolve(true)
          next.onerror = () => resolve(false)
        })
        old.after(next)
        if (await ready) {
          old.remove()
          close()
          updated()
          return
        }
        next.remove()
      }
    }
    const res = await fetch(location.href, { headers: { accept: 'text/html' }, cache: 'no-store' })
    if (!(res.headers.get('content-type') ?? '').includes('text/html')) return reload()
    const next = new DOMParser().parseFromString(await res.text(), 'text/html')
    const m = await morphing
    // New stylesheets are fetched first, so the swap shows no unstyled frame.
    const have = new Set(
      [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')].map((l) => l.href),
    )
    await Promise.all(
      [...next.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')]
        .map((l) => l.href)
        .filter((href) => !have.has(href))
        .map((href) => fetch(href).catch(() => undefined)),
    )
    close()
    if (kind === 'css') {
      // Only the head's stylesheets change: kept ones stay in place, new ones go after the one before them
      // in the new page (equal-precedence CSS depends on the order), gone ones are removed.
      const styles = 'link[rel=stylesheet],style'
      const now = [...document.head.querySelectorAll(styles)]
      const byKey = new Map(now.map((el) => [el.outerHTML, el]))
      const want = [...next.head.querySelectorAll(styles)]
      const keys = new Set(want.map((el) => el.outerHTML))
      let prev: Element | null = null
      for (const w of want) {
        let el = byKey.get(w.outerHTML)
        if (!el) {
          el = document.importNode(w, true)
          own(el)
          if (prev) prev.after(el)
          else if (now[0]) now[0].before(el)
          else document.head.append(el)
        }
        prev = el
      }
      for (const el of now) if (!keys.has(el.outerHTML)) el.remove()
      updated()
      return
    }
    // A streamed page arrives whole here: each finished region goes in place of its fallback.
    for (const t of next.querySelectorAll<HTMLTemplateElement>('template[data-fq]')) {
      next.getElementById(`fq${t.dataset.fq}`)?.replaceWith(t.content)
      t.nextElementSibling?.remove()
      t.remove()
    }
    m.mergeHead(next)
    const state: ReturnType<typeof liveSignals> = Reflect.get(globalThis, Symbol.for(signalsKey))
    state.refresh(document.body, () => m.morph(document.body, next.body))
    // Stores created from now on read the new server state; live ones keep their values.
    const stores = registry()
    if (stores) stores.serverState = undefined
    updated()
  }
  const ws = new WebSocket(
    `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}${reloadPath}`,
  )
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data) as {
      type: string
      message?: string
      swap?: SheetSwap
      patterns?: string[]
      stores?: boolean
    }
    // The page's stores are the old code's, here and on the pages it goes to: an island may use what only the new one has.
    if (m.stores && registry()?.stores?.size) return reload()
    if (m.type === 'css' || m.type === 'update') {
      if (
        m.patterns &&
        !host &&
        !location.pathname.includes('%') &&
        !m.patterns.some((pattern) => matches(pattern, location.pathname))
      )
        return
      const kind = m.type
      queue = queue
        .then(() => update(kind, m.swap))
        .catch((e: unknown) => {
          console.warn('[fyrqo] live update failed, reloading:', e)
          reload()
        })
    } else if (m.type === 'reload') reload()
    else if (m.type === 'error') show('Build error', m.message ?? '')
  }
  let opened = false
  ws.onopen = () => {
    opened = true
  }
  // The dev server restarts, or it refused this address: then a reload changes nothing.
  ws.onclose = () => {
    if (opened) setTimeout(reload, 1000)
    else
      console.warn(
        `[fyrqo] This page gets no live updates: its connection to the dev server was refused. If you opened it through a proxy or a tunnel, add ${location.hostname} to dev.hosts in fyrqo.config.ts, and let the proxy pass WebSockets on.`,
      )
  }
}

/** The scripts of every page of an app (or of its `service`) in dev; `buildError` opens the overlay right away. */
export function devClient(buildError: string | null = null, service?: string): string {
  const own = service ? `?${SERVICE_PARAM}=${encodeURIComponent(service)}` : ''
  const args = [RELOAD_PATH + own, MORPH_PATH, buildError, STORES_KEY.description ?? '']
    .map(scriptJson)
    .join(',')
  const key = scriptJson(DEV_SIGNALS)
  // At once: the islands of a page that is still being sent start before any module script of its head.
  const refused = scriptJson(REFUSED)
  return `<script>(${liveSignals.toString()})(${key});(${watchPolicy.toString()})(${refused})</script><script type="module">(${client.toString()})(${args},${updatesPage.toString()},${key},${mapStack.toString()},${scriptJson(STACK_PATH + own)},${refused})</script>`
}
