/**
 * Which values the app's types call a posted form. A form is an object of fields in Rust, so only its type tells that
 * `form.get(name)` in a function of the app is the method: `(form: FormData)`, `({ form }: { form: FormData })`.
 */
import type { Program } from 'oxc-parser'
import { type AnyNode, asNode, asNodes } from '../ast.ts'
import { nameOf } from '../routes.ts'

/** The members of the object types a module declares, by the type's name. */
export type ObjectTypes = ReadonlyMap<string, readonly AnyNode[]>

const MISSING = /^TS(Null|Undefined|Void)Keyword$/

/** Whether a type is `FormData`, also one that may be missing: `FormData | null`. */
export function isFormType(type: AnyNode | undefined): boolean {
  if (type?.type === 'TSParenthesizedType') return isFormType(asNode(type.typeAnnotation))
  if (type?.type !== 'TSUnionType') return nameOf(type?.typeName) === 'FormData'
  const types = asNodes(type.types)
  return types.some(isFormType) && types.every((t) => isFormType(t) || MISSING.test(t.type))
}

const membersOf = (type: AnyNode | undefined): readonly AnyNode[] | undefined =>
  type?.type === 'TSTypeLiteral' ? asNodes(type.members) : undefined

/** The object types of a module's top level: `interface Q { … }`, `type Q = { … }`. */
export function objectTypes(program: Program): ObjectTypes {
  const types = new Map<string, readonly AnyNode[]>()
  for (const statement of asNodes(program.body)) {
    const node = asNode(statement.declaration) ?? statement
    const members =
      node.type === 'TSInterfaceDeclaration'
        ? asNodes(asNode(node.body)?.body)
        : node.type === 'TSTypeAliasDeclaration'
          ? membersOf(asNode(node.typeAnnotation))
          : undefined
    const name = nameOf(node.id)
    if (name && members) types.set(name, members)
  }
  return types
}

const FIXED =
  /^TS(String|Number|Boolean|BigInt|Null|Undefined|Void|Literal|TemplateLiteral)(Keyword|Type)$/

/** Whether every value of a type is a text, a number, `true` or nothing: nobody can change one. */
export const isFixedType = (type: AnyNode): boolean =>
  type.type === 'TSUnionType' ? asNodes(type.types).every(isFixedType) : FIXED.test(type.type)

/** The type a declaration writes for a name or a field: `Post` of `post: Post`. */
export const typeOf = (node: AnyNode | undefined): AnyNode | undefined =>
  asNode(asNode(node?.typeAnnotation)?.typeAnnotation)

/** The type of the items of a list type: `Post` of `Post[]`, `readonly Post[]` and `Array<Post>`. */
export function itemOf(type: AnyNode): AnyNode | undefined {
  if (type.type === 'TSArrayType') return asNode(type.elementType)
  if (type.type === 'TSTypeOperator' || type.type === 'TSParenthesizedType') {
    const inner = asNode(type.typeAnnotation)
    return inner && itemOf(inner)
  }
  if (!/^(Readonly)?Array$/.test(nameOf(type.typeName) ?? '')) return undefined
  return asNodes(asNode(type.typeArguments)?.params)[0]
}

/** The fields of an object type with their types. */
export function fieldsOf(type: AnyNode, types: ObjectTypes): ReadonlyMap<string, AnyNode> {
  const members = membersOf(type) ?? types.get(nameOf(type.typeName) ?? '') ?? []
  return new Map(
    members.flatMap((m): [string, AnyNode][] => {
      const [key, field] = [nameOf(m.key), typeOf(m)]
      return key && field ? [[key, field]] : []
    }),
  )
}

/** The fields of an object type that hold a form: `form` of `{ form: FormData; id: string }`. */
export function formFields(type: AnyNode | undefined, types: ObjectTypes): ReadonlySet<string> {
  const name = nameOf(type?.typeName)
  const members = membersOf(type) ?? (name ? types.get(name) : undefined) ?? []
  return new Set(
    members.flatMap((m) => {
      const key = nameOf(m.key)
      return key && isFormType(asNode(asNode(m.typeAnnotation)?.typeAnnotation)) ? [key] : []
    }),
  )
}
