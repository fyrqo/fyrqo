/**
 * What a function in Duoryn throws, as the one text that its `Err` has. The compiler writes a mark before every one, so
 * no text that a visitor sent can pass a plain error, whose message is for the log alone, off as an answer.
 */

/** Before `error(status, text)` and `notFound(text)`. The status and a blank follow, and then the text. */
export const ANSWER = '\u0001'
/** Before the text of `new Error(text)`. */
export const PLAIN = '\u0002'
/**
 * All of the text when a cut went through the middle of a character, such as an emoji. JavaScript has halves of one and
 * Duoryn does not, so what called the function has to call the JavaScript in its place. No `catch` of the app gets it.
 */
export const HALF = '\u0004'

/** Before `redirect(to, status)` that a page or a function of the app throws. The status and a blank follow, and then the address. */
export const AWAY = '\u0005'

/** Before the JSON of what the action of a page gives its page, which goes to who draws it. Nothing follows for `undefined`. */
export const SHOWN = '\u0006'

/**
 * Before an error of a class of the app (`own-errors.ts`): its `name`, the marks of its class and of those above it, a
 * line break, its fields as JSON, a line break, and then the message.
 */
export const OWN_ERROR = '\u0007'

export type Thrown =
  /** `new Error(message)` */
  | { readonly is: 'error'; readonly message: string }
  /** `error(status, message)`. The status is any number, as in JavaScript. */
  | { readonly is: 'answer'; readonly status: number; readonly message: string }
  /** The JavaScript has to do it (`HALF`). */
  | { readonly is: 'half' }
  /** A mistake that ended the function, such as a recursion without an end. */
  | { readonly is: 'stopped'; readonly message: string }

/** What the text of an error means. `failed`: Duoryn itself ended the function, which no code of the app wrote. */
export function readError(text: string, failed: boolean): Thrown {
  if (failed) return { is: 'stopped', message: text }
  if (text === HALF) return { is: 'half' }
  // Only the first character counts. A text without a mark is none that the compiler wrote.
  if (text.startsWith(PLAIN)) return { is: 'error', message: text.slice(PLAIN.length) }
  const end = text.indexOf(' ')
  if (!text.startsWith(ANSWER) || end < 0) return { is: 'error', message: text }
  const status = Number(text.slice(ANSWER.length, end))
  return { is: 'answer', status, message: text.slice(end + 1) }
}
