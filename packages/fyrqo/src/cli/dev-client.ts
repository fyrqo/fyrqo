/**
 * Browser code injected by `fyrqo dev` (never in production builds): live reload over a
 * WebSocket, and an overlay that shows build errors, uncaught errors and failed islands.
 */
export const RELOAD_PATH = '/__fyrqo/reload'

const client = (reloadPath: string, initial: string | null): void => {
  const css = `:host{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgb(10 8 6/.72);backdrop-filter:blur(6px);font:14px/1.5 ui-sans-serif,system-ui,sans-serif;color:#f6efe9}
.box{inline-size:min(100% - 2rem,56rem);max-block-size:calc(100% - 2rem);overflow:auto;background:#1b1512;border:1px solid #ff6a0055;border-top:4px solid #ff6a00;border-radius:12px;padding:1.25rem 1.5rem;box-shadow:0 30px 80px #000a}
header{display:flex;gap:1rem;align-items:center;justify-content:space-between}
h2{margin:0;font-size:15px;color:#ff8a3d;letter-spacing:.02em}
p{margin:.75rem 0;font-size:16px;font-weight:600;white-space:pre-wrap}
pre{margin:0;padding:1rem;background:#0f0c0a;border-radius:8px;overflow:auto;font:12.5px/1.6 ui-monospace,monospace;color:#d8cfc8}
button{font:inherit;color:inherit;background:#ffffff14;border:1px solid #ffffff26;border-radius:8px;padding:.25rem .75rem;cursor:pointer}
small{display:block;margin-top:.75rem;color:#a79a90}`
  let host: HTMLElement | null = null
  const close = (): void => {
    host?.remove()
    host = null
  }
  const show = (title: string, message: string, stack = ''): void => {
    close()
    host = document.createElement('fyrqo-dev-overlay')
    const root = host.attachShadow({ mode: 'open' })
    const clean = stack.replaceAll(location.origin, '').replace(/\?[^:\s)]*/g, '')
    root.innerHTML = `<style>${css}</style><div class="box" role="alertdialog" aria-label="${title}"><header><h2></h2><button type="button">Close (Esc)</button></header><p></p><pre></pre><small>Fix the code and save: the page reloads on its own.</small></div>`
    ;(root.querySelector('h2') as HTMLElement).textContent = title
    ;(root.querySelector('p') as HTMLElement).textContent = message
    const pre = root.querySelector('pre') as HTMLElement
    if (clean.trim()) pre.textContent = clean
    else pre.remove()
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
  // An island whose server HTML did not match was rendered from scratch: worth knowing, not an error.
  addEventListener('fyrqo:mismatch', (e) => {
    const island = (e.target as HTMLElement).dataset
    console.warn(
      `[fyrqo] island <${island.e}> did not match its server HTML, so it was rendered again (its entrance animations replay, focus and scroll inside reset). Make the server and browser render the same structure.`,
      (e as CustomEvent).detail,
    )
  })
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
  const ws = new WebSocket(
    `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}${reloadPath}`,
  )
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data) as { type: string; message?: string }
    if (m.type === 'reload') reload()
    else if (m.type === 'error') show('Build error', m.message ?? '')
  }
  ws.onclose = () => setTimeout(reload, 1000)
}

/** The `<script>` to add to every dev page; `buildError` opens the overlay right away. */
export function devClient(buildError: string | null = null): string {
  const args = `${JSON.stringify(RELOAD_PATH)},${JSON.stringify(buildError)}`.replace(
    /</g,
    '\\u003c',
  )
  return `<script type="module">(${client.toString()})(${args})</script>`
}
