/** What is said of code that stays JavaScript beside a Rust program (RFC 0046 §4). */
import { refusedElsewhere } from '../../targets/rule.ts'

export const BESIDE = {
  calls: refusedElsewhere(
    'a call that can’t wait, of a function that stays JavaScript',
    (name: string) =>
      `\`${name}()\` stays JavaScript, and nothing can wait for its answer here. Call it from an \`async\` function.`,
  ),
  passed: refusedElsewhere(
    'a value of Fyrqo given to a function that stays JavaScript',
    (value: string, name: string) =>
      `\`${name}()\` stays JavaScript and gets plain data only. \`${value}\` is a value of Fyrqo's own: pass on what the function needs of it, such as \`url.href\` or \`error.message\`.`,
  ),
  constant: refusedElsewhere(
    'a constant that stays JavaScript',
    (name: string) =>
      `\`${name}\` stays JavaScript, because its value can't be made in Rust. Code that uses it has to stay with it, in a function that takes and returns plain data.`,
  ),
  shared: refusedElsewhere(
    'state that the program and the JavaScript beside it would both keep',
    (name: string, by: string) =>
      `\`${name}\` is used by compiled code and by \`${by}\`, which stays JavaScript: each would have its own copy. Pass its value to \`${by}\`, or keep it in a store such as \`ctx.kv\`.`,
  ),
} as const
