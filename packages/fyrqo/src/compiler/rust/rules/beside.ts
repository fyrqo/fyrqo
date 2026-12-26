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
    (name: string, by: string, how: 'uses' | 'changes' | 'is given' = 'uses') =>
      ({
        uses: `\`${name}\` is used by compiled code and by \`${by}\`, which stays JavaScript: each would have its own copy. Pass its value to \`${by}\`, or keep it in a store such as \`ctx.kv\`.`,
        changes: `\`${by}\` stays JavaScript and changes \`${name}\`, so \`${name}\` stays there with the code that reads it. Keep it in a store such as \`ctx.kv\` or in the database: each process has its own copy anyway.`,
        'is given': `\`${by}\` stays JavaScript and changes \`${name}\`, of which it gets a copy. Let it give back what it makes: \`${name} = ${by}(${name})\`.`,
      })[how],
  ),
  together: refusedElsewhere(
    'loaders that change the same part of a request at the same time, when one stays JavaScript',
    (what: string, other: string) =>
      `This loader stays JavaScript and has its own copy of \`ctx.${what}\` while it runs. The loader of ${other} runs at the same time, and one of them changes it. Do it in a \`before\` hook, or in one loader.`,
  ),
} as const
