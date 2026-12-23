/** `zod` as far as the guide uses it: a Standard Schema with JSON Schema output. */
interface Schema<T> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: 'zod'
    readonly validate: (value: unknown) => { value: T } | { issues: { message: string }[] }
    readonly types?: { readonly input: T; readonly output: T }
    readonly jsonSchema: {
      input(options: { target: string }): Record<string, unknown>
      output(options: { target: string }): Record<string, unknown>
    }
  }
}
interface Text extends Schema<string> {
  min(length: number): Text
}
export const z: {
  string(): Text
  object<S extends Record<string, Schema<unknown>>>(
    shape: S,
  ): Schema<{ [K in keyof S]: S[K] extends Schema<infer T> ? T : never }>
}
