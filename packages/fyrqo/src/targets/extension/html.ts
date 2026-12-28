/**
 * A prerendered page as an extension can show it. Its content security policy lets no inline script run, by a hash or a
 * nonce either, so each one becomes a file that is named in its place.
 */
import { runsScript } from '#server/inventory'

export interface ExtensionPage {
  html: string
  /** What of the page no extension runs. */
  problems: string[]
}

interface Script {
  type: string
  src: string | null
  text: string
}

/** The scripts of a page, in order. */
function scriptsOf(html: string): Script[] {
  const scripts: Script[] = []
  new HTMLRewriter()
    .on('script', {
      element(el) {
        scripts.push({ type: el.getAttribute('type') ?? '', src: el.getAttribute('src'), text: '' })
      },
      text(chunk) {
        const script = scripts.at(-1)
        if (script) script.text += chunk.text
      },
    })
    .transform(html)
  return scripts
}

/** What is wrong with a script here, whatever is done about it. */
function problemOf({ type, src, text }: Script): string | undefined {
  if (src && /^(?:https?:)?\/\//i.test(src))
    return `<script src="${src}"> is on another server, and an extension runs only its own files`
  // Fyrqo's own import map has hashes of the files alone.
  if (type === 'importmap' && /"imports"/.test(text))
    return 'an import map: an extension can not have one. Import the packages, and the build bundles them'
  return undefined
}

/** `script` writes a script's code to a file of the extension and gives its address; `first` runs before all others. */
export function extensionPage(
  html: string,
  script: (code: string) => string,
  first: string,
): ExtensionPage {
  const scripts = scriptsOf(html)
  const problems = new Set(scripts.flatMap((s) => problemOf(s) ?? []))
  let at = -1
  const inline = (s: Script | undefined): s is Script =>
    s !== undefined && s.src === null && runsScript(s.type) && s.text.trim() !== ''
  const out = new HTMLRewriter()
    .on('head', {
      element(el) {
        el.prepend(`<script src="${first}"></script>`, { html: true })
      },
    })
    .on('script', {
      element(el) {
        const s = scripts[++at]
        if (!inline(s)) return
        // Rules for pages to load ahead and import maps can't be files, and the pages are on the disk already.
        if (s.type === 'speculationrules' || s.type === 'importmap') el.remove()
        else el.setAttribute('src', script(s.text))
      },
      text(chunk) {
        if (inline(scripts[at])) chunk.remove()
      },
    })
    .on('*', {
      element(el) {
        for (const [name, value] of el.attributes)
          if (/^on[a-z]+$/.test(name))
            problems.add(`${name}="…" on <${el.tagName}>: use an event handler of a component`)
          else if (/^\s*javascript:/i.test(value))
            problems.add(`a javascript: address on <${el.tagName}>`)
      },
    })
    .transform(html)
  return { html: out, problems: [...problems] }
}
