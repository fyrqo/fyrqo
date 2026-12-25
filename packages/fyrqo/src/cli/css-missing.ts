/**
 * `css.missing`: with `css.split`, a page that uses a class whose rules are bundled for other routes only. The page
 * builds and works, and stands there without its layout. Read from the prerendered pages: what a browser adds later
 * is not in them.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { RenderReport } from '#adapters/utils/report'
import { bundleCss } from './css-bundle.ts'
import { type CssPlan, type ImportGraph, type RouteSources, selectors } from './css-split.ts'
import {
  CSS_COMMENT,
  CSS_ESCAPE,
  CSS_NAME,
  CSS_STRING,
  CSS_URL,
  unescapeCss,
} from './css-tokens.ts'

/** What a split build knows of its styles: who loads which file, and who imports it. */
export interface PageStyles {
  plan: CssPlan
  graph: ImportGraph
  routes: RouteSources[]
}

/** Classes of one stylesheet that a component uses on pages which do not load it. */
export interface MissingStyles {
  sheet: string
  /** The module that names the class, where one does. */
  component: string | undefined
  classes: string[]
  /** Route patterns, or the path of a page that no route has (`404.html`). */
  pages: string[]
}

/** A class, and what can hold a dot that is none: comments, strings, addresses. */
const CLASS = new RegExp(
  `${CSS_COMMENT}|${CSS_STRING}|${CSS_URL}|\\.(?!\\d)(?<name>${CSS_NAME})|${CSS_ESCAPE}`,
  'g',
)
/** What a rule excludes is not on the page. */
const NOT = /:not\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g
/** The classes that a selector or a whole sheet names, as an element's `class` has them. */
export function classNames(css: string): string[] {
  const names: string[] = []
  for (const { groups } of css.matchAll(CLASS))
    if (groups?.name) names.push(unescapeCss(groups.name))
  return names
}

const once = <T>(make: (key: string) => T): ((key: string) => T) => {
  const known = new Map<string, T>()
  return (key) => {
    const found = known.get(key) ?? make(key)
    known.set(key, found)
    return found
  }
}

/** The classes a page has, and those that its own `<style>` and linked files give rules for. */
function readPage(html: string, linked: (href: string) => Set<string>) {
  const used = new Set<string>()
  const styled = new Set<string>()
  let inline = ''
  new HTMLRewriter()
    .on('[class]', {
      element(el) {
        for (const name of (el.getAttribute('class') ?? '').split(/\s+/)) if (name) used.add(name)
      },
    })
    .on('link[rel="stylesheet"]', {
      element(el) {
        for (const name of linked(el.getAttribute('href') ?? '')) styled.add(name)
      },
    })
    .on('style', {
      text(chunk) {
        inline += chunk.text
      },
    })
    .transform(html)
  for (const name of classNames(inline)) styled.add(name)
  return { used, styled }
}

/** Collects the pages of a build as they are rendered, and says which of them miss styles. */
export function pageStyleCheck(styles: PageStyles, clientDir: string) {
  const { plan, graph, routes } = styles
  const text = once((file) => bundleCss([file], true).css)
  /** Per rule of a file, the classes that must all be on a page before it can matter there. */
  const rules = once((file) =>
    [...selectors(text(file))]
      .map((selector) => [...new Set(classNames(selector.replace(NOT, '')))])
      .filter((classes) => classes.length > 0),
  )
  const styledBy = once((file) => new Set(classNames(text(file))))
  const linked = once((href) => {
    const path = URL.parse(href, 'http://page')?.pathname ?? ''
    const file = join(clientDir, path)
    return new Set(
      path.endsWith('.css') && existsSync(file) ? classNames(readFileSync(file, 'utf8')) : [],
    )
  })
  const source = once((file) => (existsSync(file) ? readFileSync(file, 'utf8') : ''))
  const files = new Map(routes.map((route) => [route.pattern, route.files]))

  /** The first module of a route that names the class. */
  const component = (pattern: string | undefined, name: string): string | undefined => {
    const word = new RegExp(`(?<![\\w-])${RegExp.escape(name)}(?![\\w-])`)
    const seen = new Set(files.get(pattern ?? '') ?? [])
    for (const file of seen) {
      if (/\.[cm]?[jt]sx?$/.test(file) && word.test(source(file))) return file
      for (const next of graph.get(file) ?? []) seen.add(next)
    }
    return undefined
  }

  const found = new Map<string, MissingStyles>()
  const add = (html: string, path: string, pattern: string | undefined): void => {
    const own = plan.routes.get(pattern ?? '') ?? []
    const loaded = new Set([...plan.shared, ...own])
    const { used, styled } = readPage(html, linked)
    const has = (name: string): boolean =>
      styled.has(name) || [...loaded].some((file) => styledBy(file).has(name))
    for (const sheet of plan.order) {
      if (loaded.has(sheet)) continue
      for (const classes of rules(sheet)) {
        if (!classes.every((name) => used.has(name))) continue
        for (const name of classes) {
          if (has(name)) continue
          const from = component(pattern, name)
          const key = JSON.stringify([sheet, from])
          const entry = found.get(key) ?? { sheet, component: from, classes: [], pages: [] }
          found.set(key, entry)
          const page = pattern ?? path
          if (!entry.classes.includes(name)) entry.classes.push(name)
          if (!entry.pages.includes(page)) entry.pages.push(page)
        }
      }
    }
  }
  return {
    /** The report of a build, with this check beside it. */
    beside: (report: RenderReport): RenderReport => ({
      detail: true,
      rendered(path, page, body, seed, pattern) {
        report.rendered(path, page, body, seed, pattern)
        if (page && typeof body !== 'number')
          add(typeof body === 'string' ? body : new TextDecoder().decode(body), path, pattern)
      },
    }),
    found: (): MissingStyles[] => [...found.values()],
  }
}

const few = (list: string[]): string =>
  list.slice(0, 3).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '')

/** What the build says of them, a line each. */
export function missingStylesNotes(missing: MissingStyles[], root: string): string[] {
  const name = (file: string): string => relative(root, file).split('\\').join('/')
  return missing.map(({ sheet, component, classes, pages }) => {
    const names = few(classes.map((c) => `\`.${c}\``))
    const where = component ? ` (${name(component)})` : ''
    const into = component ? name(component) : 'the component that uses it'
    return `[fyrqo] css.split: ${few(pages)} uses ${names}${where} without its rules: ${name(sheet)} is loaded on other routes only. Import it in ${into}.`
  })
}
