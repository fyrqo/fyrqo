import schema from './note.schema.json'

// Use a reviewed, self-contained JSON Schema. A plain JSON import loses literal types.
await Bun.write(
  '.fyrqo/note-schema.ts',
  `export const newNote = ${JSON.stringify(schema)} as const\n`,
)
