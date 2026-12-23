/** Writes `src/models.ts` from `schema.json`: the reader's own generator (`types.generate`). */
const { title, properties }: { title: string; properties: Record<string, { type: string }> } =
  await Bun.file('schema.json').json()
const fields = Object.entries(properties).map(([name, { type }]) => `  ${name}: ${type}`)
await Bun.write('src/models.ts', `export interface ${title} {\n${fields.join('\n')}\n}\n`)
