import { projects } from './app.ts'

export const GUARD = 'export const guard = () => true\n'
export const RULES = 'export const rules = { cache: false }\n'
export const PAGE = 'export default () => null\n'
/** A layout that only renders its pages. */
export const PLAIN = 'export default (props) => props.children\n'

/** Temp projects with Rust endpoints: `app` writes one, `remove` deletes them all. */
export function rustApps() {
  const { create, remove } = projects()
  /**
   * An app with `routes` (files under `src/routes`) and a backend crate: each endpoint is a method and a path, its
   * function takes the path's parameters. The addon answers a call with the function's name and arguments.
   */
  function app(
    endpoints: Record<string, string>,
    routes: Record<string, string>,
    config = '{}',
  ): string {
    const code = Object.entries(endpoints).map(([name, endpoint]) => {
      const [method, path = ''] = endpoint.split(' ')
      const args = [...path.matchAll(/\[(\w+)\]/g)].map(([, arg]) => `${arg}: String`)
      if (method === 'POST') args.push('body: String')
      return `#[fyrqo::api(${method}, "${path}")]\npub fn ${name}(${args.join(', ')}) -> String { todo!() }\n`
    })
    return create({
      'fyrqo.config.ts': `export default ${config}\n`,
      'server/Cargo.toml': '[package]\nname = "test-server"\n',
      'server/src/lib.rs': code.join(''),
      'addon.cjs': 'exports.call = (name, args) => JSON.stringify([name, ...JSON.parse(args)])',
      ...Object.fromEntries(Object.entries(routes).map(([f, text]) => [`src/routes/${f}`, text])),
    })
  }
  return { app, remove }
}
