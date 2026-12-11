import type { PageProps } from 'fyrqo'

/** Takes the POST: what matters to the test is the request the browser sent. */
export function action() {
  return { sent: true }
}

/**
 * One form by GET and one by POST (URL-encoded), each with a file, an empty file field, a note of two lines, a
 * field whose name has a line break in it, and two named buttons. With `?native=1` the forms are the browser's
 * own (`data-reload`), to compare what it sends with what the router sends.
 */
export default function Wire(props: PageProps) {
  const native = props.url.searchParams.has('native')
  return (
    <>
      <h1>Wire</h1>
      {['get', 'post'].map((method) => (
        <form id={method} method={method} action="/wire" data-reload={native}>
          <input type="file" name="attachment" aria-label="Attachment" />
          <input type="file" name="empty" aria-label="Nothing" />
          <textarea name="note" aria-label="Note" />
          <input type="hidden" name={'two\nlines'} value="kept" />
          <button type="submit" name="intent" value="preview">
            Preview
          </button>
          <button type="submit" name="intent" value="save">
            Save
          </button>
        </form>
      ))}
    </>
  )
}
