const CODES = { red: '31', green: '32', yellow: '33', cyan: '36', orange: '38;5;208' }

/** A text in a colour of the terminal, or as it is when the user wants none (https://no-color.org). */
export const colour = (name: keyof typeof CODES, text: string): string =>
  process.env.NO_COLOR ? text : `\x1b[${CODES[name]}m${text}\x1b[0m`
