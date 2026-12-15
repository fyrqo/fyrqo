/** Route patterns as OpenAPI paths. */

/**
 * A route param (`[slug]`, `[...rest]`, `[[opt]]`). Its name has no `[`: with `[^\]]+`, a run of `[` with no `]` was
 * rescanned to the end from each one (quadratic).
 */
export const PARAM = /\[\[?(?:\.\.\.)?([^[\]]+)\]\]?/g

/** `/blog/[slug]` → `/blog/{slug}`; `[...rest]` and `[[opt]]` → `{rest}`, `{opt}`. */
export function openapiPath(pattern: string): string {
  return pattern.replace(PARAM, '{$1}')
}
