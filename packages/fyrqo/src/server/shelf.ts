/** Fresh copies of answers that a program in front of the app's JavaScript gives out itself (`serve/hosts/duoryn-shelf.ts`). */
import type { CopyShelf } from '#serve/types'

let shelf: CopyShelf | undefined

/** The host has a program in front of this process. */
export function useShelf(own: CopyShelf): void {
  shelf = own
}

/** Where the copies go, when there is such a program. */
export const shelfOf = (): CopyShelf | undefined => shelf
