/**
 * The first fields of the object of an enum, `{ 0: 'Low' }`: the name of each number, in the order of the numbers, which
 * is that of JavaScript for such keys. Nothing where a number is none that JavaScript puts first.
 */
export function nameByNumber(
  members: readonly (readonly [name: string, value: string | number])[],
): (readonly [number: string, name: string])[] | undefined {
  const names = new Map<number, string>()
  for (const [name, value] of members) if (typeof value === 'number') names.set(value, name)
  if ([...names.keys()].some((n) => !Number.isInteger(n) || n < 0 || n > 4_294_967_294))
    return undefined
  return [...names].sort(([a], [b]) => a - b).map(([n, name]) => [String(n), name])
}
