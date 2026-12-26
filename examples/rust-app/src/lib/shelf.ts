export interface Book {
  id: number
  title: string
  read: boolean
}

/**
 * Lists that this process keeps while it runs, which the page `/shelf` and the endpoint `/api/shelf` share. An app keeps
 * such data in a store or a database: every process has lists of its own, and a restart empties them.
 */
export const books: Book[] = [{ id: 1, title: 'Moby Dick', read: false }]
export const asked: string[] = []

/** Changes the list itself, which code that compiles to Rust can't. */
export function put(list: Book[], title: string): number {
  return list.push({ id: list.length + 1, title, read: false })
}
