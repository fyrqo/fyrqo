/** After the name of an endpoint that is called with its request. No function in Rust has a `$` in its name. */
export const REQUEST = '$request'

/** What a crate of the app gives its TypeScript. */
export interface RustCrate {
  ident: string
  exports: { name: string; wrapper: string; request?: { wrapper: string } }[]
}

/** The function's own name at the end of its path, as an error names it: `item` of `shop::item$request`. */
export const functionName = (path: string): string =>
  path.slice(path.lastIndexOf('::') + 2).replace(REQUEST, '')

/** Every wrapper that TypeScript can call, by `crate.name`. */
export function wrappersOf(crates: readonly RustCrate[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const { ident, exports } of crates)
    for (const { name, wrapper, request } of exports) {
      out.set(`${ident}.${name}`, wrapper)
      if (request) out.set(`${ident}.${name}${REQUEST}`, request.wrapper)
    }
  return out
}
