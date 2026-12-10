/**
 * The compiler and the build emit imports of `@fyrqo/<area>` (`@fyrqo/dom`, `@fyrqo/server/runtime`, …), the
 * names the areas had as packages before RFC 0010. They resolve to this package's own areas (`#dom`,
 * `#server/runtime`), and so do an app's imports of the old packages: `@fyrqo/adapter-node` is
 * `#adapters/node`, `@fyrqo/target-tauri` is `#targets/tauri`.
 */
export function areaSpecifier(specifier: string): string {
  const m = /^@fyrqo\/([\w-]+)(\/.*)?$/.exec(specifier)
  if (!m) return specifier
  const name = m[1] as string
  const area = name.startsWith('adapter-')
    ? `adapters/${name.slice('adapter-'.length)}`
    : name.startsWith('target-')
      ? `targets/${name.slice('target-'.length)}`
      : name
  return `#${area}${m[2] ?? ''}`
}
