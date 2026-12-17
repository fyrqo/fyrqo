/**
 * The types plugins add (RFC 0031 §1): what each installed plugin's `derive` puts on `ctx`, and its key in `rules`.
 * `fyrqo sync` writes the app's plugins down (`.fyrqo/types/plugins.d.ts`, from `plugins` in `fyrqo.config.ts`); a
 * plugin that isn't installed adds nothing, so its `ctx` key and its rule key are type errors. The keys join the
 * route rules' own (`Rules` in `rules.ts`).
 */

/**
 * The app's plugins, as `fyrqo sync` writes them down: `{ plugins: typeof config.plugins }`. Empty without any.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface PluginRegistry {}

/** What a plugin carries for the types alone: its name, what its `derive` adds to `ctx`, and its rule's type. */
export interface PluginTypes<N extends string = string, D = unknown, R = unknown> {
  readonly '~types'?: { readonly name: N; readonly derive: D; readonly rule: R }
}

/** The plugins `fyrqo sync` wrote down, one union member each; `never` without any. */
type Installed = PluginRegistry extends { plugins: infer L }
  ? L extends readonly (infer P)[]
    ? P
    : never
  : never

type TypesOf<P> = P extends { readonly '~types'?: infer T } ? NonNullable<T> : never

/** What one plugin's `derive` adds; `unknown` for none. */
type DeriveOf<P> =
  TypesOf<P> extends { derive: infer D } ? (unknown extends D ? unknown : D) : unknown

/**
 * What a list of plugins adds to `ctx` together: `PluginValues<typeof tenant | typeof sessions>`. Each plugin's on
 * its own, then intersected: inferred from the union at once, a plugin that adds nothing (a built-in) would widen
 * the others' to `{}`.
 */
export type PluginValues<P = Installed> = [P] extends [never]
  ? unknown
  : (P extends unknown ? (values: DeriveOf<P>) => void : never) extends (values: infer I) => void
    ? I
    : never

/**
 * The rule keys of a list of plugins: each plugin's name, with the type of its `rules` schema. `null` turns it off
 * for a path, a layout, a route or a method. None without plugins written down: a key no installed plugin has is a
 * type error, as a misspelt built-in key is.
 */
export type PluginRules<P = Installed> = [P] extends [never]
  ? Record<never, never>
  : {
      [K in P as TypesOf<K> extends { name: infer N extends string } ? N : never]?: RuleOf<K> | null
    }

type RuleOf<P> = TypesOf<P> extends { rule: infer R } ? R : unknown
