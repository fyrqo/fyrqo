import type { HeadData, PageProps } from 'fyrqo'
import { marked } from 'marked'
import { render, titleOf } from '../../lib/notes.ts'

const NOTES = ['# First\nwith **bold**', '# Second\n- a\n- b']

export const head: HeadData = { title: 'Notes' }

export function loader() {
  return { count: NOTES.length }
}

/** Markdown by a package, in the HTML of a page that Rust makes. */
export default function Notes({ data }: PageProps<'/notes'>) {
  return (
    <main>
      <h1>{data.count} notes</h1>
      {NOTES.map((note) => (
        <article title={titleOf(note)}>
          <p>{marked.lexer(note).length} parts</p>
          <div innerHTML={render(note)} />
        </article>
      ))}
    </main>
  )
}
