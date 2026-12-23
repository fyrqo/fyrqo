import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { browserElements } from '../../src/cli/element-imports.ts'
import { checkPortable } from '../../src/cli/rust.ts'
import { island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const IMPORTER = `'use island'
import { signal } from 'fyrqo'
import './é.css'; import './element'
export const count = signal(0)
`

/** The importer's server source, with what `import './element'` reaches in `files`. */
function server(files: Record<string, string>, importer = IMPORTER): string {
  const root = create({ 'src/é.css': '', 'src/island.tsx': importer, ...files })
  const file = join(root, 'src/island.tsx')
  return browserElements(root).source(file, importer).replaceAll(root, '')
}

describe('an import that only defines custom elements', () => {
  const define = "customElements.define('x-a', A)\n"
  const left: Record<string, string> = {
    'a class and its definition': `export class A extends HTMLElement {}\n${define}`,
    'a typed class expression': `const A = class extends HTMLElement implements Shown {} as unknown as typeof HTMLElement\n${define}`,
    'an element of another kind': `class A extends HTMLButtonElement {}\n${define}`,
    'a template made on load': `const t = document.createElement('template')\nexport const define = () => customElements.define('x-a', class {})\n`,
    'an own check that needs the registry': `if (!customElements.get('x-a')) customElements.define('x-a', class {})\n`,
    'a function that runs at once': `(() => { window.customElements.define('x-a', class {}) })()\n`,
    'a template made in a static field': `class A extends Base { static template = document.createElement('template') }\nglobalThis.customElements?.define('x-a', A)\n`,
    'a mixin over the class': `const Base = mixin(HTMLElement)\nfunction mixin<T>(base: T) { return base }\nclass A extends Base {}\n${define}`,
  }
  for (const [name, code] of Object.entries(left))
    test(`is left out: ${name}`, () => {
      expect(server({ 'src/element.ts': code })).toBe(IMPORTER.replace("import './element'", ''))
    })

  test('is left out with all it imports, and its style sheets stay in order', () => {
    const files = {
      'src/element.ts': "import './first.css'\nimport './part'\nimport './last.css'\n",
      'src/part.ts': `import './part.css'\nclass A extends HTMLElement {}\n${define}`,
      'src/first.css': '',
      'src/part.css': '',
      'src/last.css': '',
    }
    expect(server(files)).toBe(
      IMPORTER.replace(
        "import './element'",
        'import "/src/first.css";import "/src/part.css";import "/src/last.css";',
      ),
    )
  })

  const kept: Record<string, string> = {
    'it checks for a browser': `if (typeof customElements !== 'undefined') customElements.define('x-a', class extends HTMLElement {})\n`,
    'it brings its own class': `const HTMLElement = globalThis.HTMLElement ?? class {}\nclass A extends HTMLElement {}\nglobalThis.customElements?.define('x-a', A)\n`,
    'it defines elements when it is asked to': `export function define(tag: string) {\n  class A extends HTMLElement {}\n  customElements.define(tag, A)\n}\n`,
    'it catches the error': `try { ${define.trim()} } catch {}\n`,
    'it only names the types': `export type Of = HTMLElement\nexport const of = (el: HTMLElement): el is HTMLInputElement => customElements.get(el.localName) !== undefined\n`,
    'it needs a browser, but has no elements': `window.track = () => {}\n`,
    'only its own names are those of browsers': `const Shim = class HTMLElement { document() {} static window = 1 }\nexport { Shim as HTMLElement }\nexport * as document from './é.css'\nglobalThis.customElements?.define('x-a', Shim)\n`,
    'it brings a registry, as Lit does on servers': `globalThis.customElements ??= { define() {} }\nclass A {}\n${define}`,
  }
  for (const [name, code] of Object.entries(kept))
    test(`stays: ${name}`, () => {
      expect(server({ 'src/element.ts': code })).toBe(IMPORTER)
    })

  test('is left out when what it brings is not all it needs', () => {
    const files = {
      'src/element.ts': "import './registry'\nimport './plain'\n",
      'src/registry.ts': 'globalThis.customElements ??= { define() {} }\n',
      'src/plain.ts': `class A extends HTMLElement {}\n${define}`,
    }
    expect(server(files)).toBe(IMPORTER.replace("import './element'", ''))
  })

  test('stays when the importer uses a name of it, or when it is a style sheet or is not found', () => {
    const element = { 'src/element.ts': `export class A extends HTMLElement {}\n${define}` }
    for (const importer of [
      "import { A } from './element'\nexport const a = A\n",
      "import './é.css'\n",
      "import './missing'\n",
    ])
      expect(server(element, importer)).toBe(importer)
  })

  test('is left out of a Rust server too', async () => {
    const root = create({
      'fyrqo.config.ts': 'export default { portable: true }',
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island("import '../element'"),
      'src/element.ts': `import './element.css'\nclass A extends HTMLElement {}\n${define}`,
      'src/element.css': '',
    })
    expect(await checkPortable(await loadConfig(root))).toBeNull()
  })
})
