/** What the `value as Type` of a file say, and whether a program has to look if that is so. */
import type { Expression, Node, SourceFile, TypeNode } from 'typescript/ast'
import type { Checker } from 'typescript/async'
import type { Claimed, TsType } from './checker.ts'
import { writtenIn } from './known-types.ts'
import type { Type } from './types.ts'

interface Reader {
  read(type: TsType): Promise<Type>
  fitsIn(from: TsType, to: TsType): Promise<boolean>
  isPlain(type: TsType): Promise<boolean>
  isFlat(type: TsType): Promise<boolean>
}

/** By the offset at which the type of the assertion begins. */
export async function claimedIn(
  checker: Checker,
  reader: Reader,
  tree: SourceFile,
  claims: readonly number[],
  is: typeof import('typescript/ast/is'),
  tokenAt: typeof import('typescript/ast').getTokenAtPosition,
): Promise<ReadonlyMap<number, Claimed>> {
  const claimed = new Map<number, Claimed>()
  for (const at of claims) {
    let node: Node | undefined = tokenAt(tree, at)
    let said: { type: TypeNode; from: Expression } | undefined
    for (; node && !said; node = node.parent) {
      const parent: Node = node.parent
      if (is.isAsExpression(parent) && parent.type === node)
        said = { type: parent.type, from: parent.expression }
      else if (is.isVariableDeclaration(parent) && parent.type === node && parent.initializer)
        said = { type: parent.type, from: parent.initializer }
    }
    if (!said) continue
    const { type, from: expression } = said
    const says = await checker.getTypeFromTypeNode(type)
    const has = await checker.getNonNullableType(await checker.getTypeAtLocation(expression))
    const only = (await reader.fitsIn(has, says)) ? undefined : await writtenIn(checker, says)
    if (only?.length !== 0) claimed.set(at, { type: await reader.read(says), only })
    else if (await reader.isPlain(says))
      claimed.set(at, { type: await reader.read(says), only: undefined, long: true })
    else if (await reader.isFlat(await checker.getNonNullableType(says)))
      claimed.set(at, { type: await reader.read(says), only: undefined, fields: true })
  }
  return claimed
}
