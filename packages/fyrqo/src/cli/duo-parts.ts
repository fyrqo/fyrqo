import { text } from '#compiler/duoryn'

/** A route's pattern as the parts that `server.duo` matches, and the names of its parameters. */
export function partsOf(pattern: string): { parts: string; names: string[] } {
  const names: string[] = []
  const parts = pattern
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      const [, maybe, rest, one] =
        /^(?:\[\[(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\])$/.exec(segment) ?? []
      const name = maybe ?? rest ?? one
      if (name) names.push(name)
      return maybe
        ? 'Part.Maybe'
        : rest
          ? 'Part.Rest'
          : one
            ? 'Part.One'
            : `Part.Fixed(${text(segment)})`
    })
  return { parts: parts.length ? `[${parts.join(', ')}]` : 'emptyList<Part>()', names }
}
