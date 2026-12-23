/** Writes `note.schema.json` as a literal, so that its keywords keep their types. */
const schema = await Bun.file(new URL('note.schema.json', import.meta.url)).text()
await Bun.write(
  new URL('src/generated/note.ts', import.meta.url),
  `export const note = ${schema.trim()} as const\n`,
)

export {}
