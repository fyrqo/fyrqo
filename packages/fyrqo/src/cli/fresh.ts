let generation = 0

/** Two edits can finish in the same millisecond. Never reuse the previous config or build. */
export function freshModule(file: string) {
  return file + '?fyrqo=' + ++generation
}
