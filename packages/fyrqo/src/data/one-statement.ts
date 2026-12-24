/**
 * One text, one statement. `prepare` of `bun:sqlite` and `node:sqlite` takes the first statement of a text and says
 * nothing of the rest, so a file with two tables made one of them and reported success.
 */

/**
 * What SQL is made of: quoted values and names, comments, words, and single marks. A doubled quote ends one value and
 * starts the next, and what is not closed goes on to the text's end.
 */
const TOKENS =
  /'[^']*(?:'|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)|\[[^\]]*(?:\]|$)|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\w+|\S/g

const COMMENT = /^(?:--|\/\*)/

/** The body of a trigger has statements of its own. */
const TRIGGER = /^(?:EXPLAIN (?:QUERY PLAN )?)?CREATE (?:TEMP |TEMPORARY )?TRIGGER /i

/** Where the statement of `tokens` ends: at its `;`, or their end. That of a trigger comes after `; END`. */
function end(tokens: readonly string[]): number {
  const trigger = TRIGGER.test(`${tokens.slice(0, 6).join(' ')} `)
  const at = tokens.findIndex(
    (token, i) =>
      token === ';' && (!trigger || (/^END$/i.test(tokens[i - 1] ?? '') && tokens[i - 2] === ';')),
  )
  return at < 0 ? tokens.length : at
}

const isMore = (token: string): boolean => token !== ';'

/** Throws when `sql` has a second statement. */
export function oneStatement(sql: string): void {
  const semicolon = sql.indexOf(';')
  // Nearly every text ends here.
  if (semicolon < 0 || semicolon === sql.trimEnd().length - 1) return
  const tokens = (sql.match(TOKENS) ?? []).filter((token) => !COMMENT.test(token))
  const first = tokens.slice(Math.max(0, tokens.findIndex(isMore)))
  if (first.slice(end(first)).some(isMore))
    throw new Error(
      'SQLite runs one statement at a time, and this text has more. Give each of them to `batch`: ctx.db.batch([{ sql }, …]).',
    )
}
