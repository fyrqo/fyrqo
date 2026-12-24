/** What the return type of a Rust function says, as written. */
import { splitTop } from './data-types.ts'

/** The parts of a `Result<T, E>`, as written. */
export function resultOf(ret: string): string[] | undefined {
  const parts = /^(?:::)?(?:\w+::)*Result\s*(?:<([\s\S]*)>)?$/.exec(ret.trim())
  return parts ? splitTop(parts[1] ?? '') : undefined
}

/** The error of a function that is only a text, and never an answer. */
const TEXT_ERROR = /^(?:(?:::)?(?:std::string::)?String|&\s*(?:'\w+\s+)?str)$/

/** Whether an endpoint is called with its request: it takes it, or its error can be `error()` or `redirect()`. */
export function wantsRequest(ret: string, takes: boolean): boolean {
  const result = resultOf(ret)
  return takes || (result !== undefined && !TEXT_ERROR.test(result[1]?.trim() ?? ''))
}
