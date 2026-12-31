/** Only the browser calls this: a server has no `document`. */
export function follow() {
  const { dataset } = document.documentElement
  if (dataset.read) return
  dataset.read = document.title
  return () => {
    dataset.read = ''
  }
}
