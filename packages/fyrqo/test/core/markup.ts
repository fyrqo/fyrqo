/** The HTML without its comments: some mark where a value or an island goes. For the tests of every area. */
export const withoutComments = (html: string): string =>
  html
    .split('<!--')
    .map((part, i) => (i === 0 ? part : part.slice(part.indexOf('-->') + '-->'.length)))
    .join('')
