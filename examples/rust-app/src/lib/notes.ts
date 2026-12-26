import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import { Marked } from 'marked'

// Packages have no Rust: this statement, these constants and the functions that hold them stay JavaScript.
dayjs.extend(utc)
const markdown = new Marked({ gfm: true })
const PREFIX = 'note'

/** Can't wait, so all of it stays. */
export const render = (text: string): string => markdown.parse(text, { async: false })

/** Holds an object of a package. */
export async function weekOf(date: string): Promise<{ from: string; days: number }> {
  const start = dayjs.utc(date).startOf('week')
  return { from: start.format('YYYY-MM-DD'), days: start.daysInMonth() }
}

/** Compiled. */
export const titleOf = (text: string): string => `${PREFIX}: ${text.split('\n')[0] ?? ''}`
