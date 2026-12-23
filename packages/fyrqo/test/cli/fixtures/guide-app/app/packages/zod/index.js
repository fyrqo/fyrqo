const schema = (json, check) => ({
  '~standard': {
    version: 1,
    vendor: 'zod',
    validate: (value) => (check(value) ? { value } : { issues: [{ message: 'Invalid input' }] }),
    jsonSchema: { input: () => json, output: () => json },
  },
})
const text = (minLength) => ({
  ...schema({ type: 'string', minLength }, (v) => typeof v === 'string' && v.length >= minLength),
  min: text,
})

export const z = {
  string: () => text(0),
  object: (shape) => {
    const standard = Object.entries(shape).map(([key, s]) => [key, s['~standard']])
    const properties = Object.fromEntries(standard.map(([key, s]) => [key, s.jsonSchema.input()]))
    return schema(
      { type: 'object', properties, required: Object.keys(shape) },
      (v) => typeof v === 'object' && v !== null && standard.every(([key, s]) => 'value' in s.validate(v[key])),
    )
  },
}
