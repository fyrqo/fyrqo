import { etag } from '#config/download'

/**
 * A tag of the children in the HTML of an island (`data-k`): a navigation keeps the island and puts in only what is new
 * among them. Empty while some of the HTML is still to come: then they are compared each time. `undefined` if the HTML
 * has no marks of them, or their text elsewhere too, in a label for example: the browser cannot write that, so the
 * island starts again when they change. The Rust runtime does the same (`children_tag`).
 */
export function childrenTag(html: string): string | undefined {
  const mark = '<!--{-->'
  const start = html.indexOf(mark)
  const end = html.lastIndexOf('<!--}-->')
  const children = html.slice(start + mark.length, end)
  // (Around them only: a long text takes a while to find in itself.)
  const elsewhere = html.slice(0, start).includes(children) || html.slice(end).includes(children)
  if (start < 0 || (children && elsewhere)) return
  return html.includes('<fyrqo-suspense ') ? '' : etag(children).slice(3, -1)
}
