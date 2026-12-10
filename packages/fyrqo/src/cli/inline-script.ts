/**
 * `JSON.stringify` for a value written into an inline `<script>`: `<` (so `</script>` and `<!--` cannot end or change
 * the element), `>` and the line separators U+2028 and U+2029 become `\u` escapes. The same value once parsed, and the
 * same bytes as `JSON.stringify` for text without those characters.
 */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}
