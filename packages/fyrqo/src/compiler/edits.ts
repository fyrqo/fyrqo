/**
 * Edits to a module's source by offsets into the original text: the compiler replaces JSX, removes server-only
 * exports and wraps islands, each at the place the parser gave it, in any order. No source maps: the compiler's
 * output is bundled by Bun, which maps it itself.
 *
 * The semantics are magic-string's, for the operations the compiler uses, so the output is the same byte for byte.
 * The text is a list of chunks of the original. Text inserted at an offset is attached to the chunk on one side of
 * it: "left" to the chunk that ends there (its `outro`), "right" to the chunk that starts there (its `intro`). An
 * overwrite drops what is attached to the chunks it replaces, its own edges included; a remove keeps the edges.
 */

/**
 * A text as a literal in generated code: every one passes through here. It keeps the HTML script parser out of data, and
 * line separators are characters in the value, never new lines in the code.
 */
export function jsLiteral(value: string | readonly string[]): string {
  return JSON.stringify(value).replace(/<(?=\/?script|!--)|[\u2028\u2029]/gi, (c) =>
    c === '<' ? '\\u003c' : c === '\u2028' ? '\\u2028' : '\\u2029',
  )
}

/** A piece of the original text, with what was inserted before and after it. */
class Chunk {
  intro = ''
  outro = ''
  content: string
  edited = false
  next: Chunk | undefined
  previous: Chunk | undefined

  constructor(
    public start: number,
    public end: number,
    public original: string,
  ) {
    this.content = original
  }

  /** Replaces the text; `keepInserts: false` also drops what was inserted on either side. */
  edit(content: string, keepInserts: boolean): void {
    this.content = content
    if (!keepInserts) {
      this.intro = ''
      this.outro = ''
    }
    this.edited = true
  }

  /** Cuts the chunk at `index`: this one keeps the text before, the new one the text after and the outro. */
  split(index: number): Chunk {
    const at = index - this.start
    const after = new Chunk(index, this.end, this.original.slice(at))
    this.original = this.original.slice(0, at)
    this.end = index
    after.outro = this.outro
    this.outro = ''
    // Only a removed chunk can be split once edited: both halves stay removed.
    if (this.edited) after.edit('', true)
    else this.content = this.original
    after.next = this.next
    if (after.next) after.next.previous = after
    after.previous = this
    this.next = after
    return after
  }

  toString(): string {
    return this.intro + this.content + this.outro
  }
}

/** A source string and the edits made to it, by offsets into the original. */
export class SourceEdits {
  private intro = ''
  private outro = ''
  private readonly first: Chunk
  /** Where the last split was found: edits come roughly in order, so the next one is usually close. */
  private searched: Chunk
  private readonly byStart = new Map<number, Chunk>()
  private readonly byEnd = new Map<number, Chunk>()

  constructor(readonly original: string) {
    this.first = new Chunk(0, original.length, original)
    this.searched = this.first
    this.byStart.set(0, this.first)
    this.byEnd.set(original.length, this.first)
  }

  /** Adds text to the very start of the result. */
  prepend(content: string): this {
    this.intro = content + this.intro
    return this
  }

  /** Adds text to the very end of the result. */
  append(content: string): this {
    this.outro += content
    return this
  }

  /** Inserts at `index`, after what is already inserted there; it stays with the text that ends at `index`. */
  appendLeft(index: number, content: string): this {
    this.split(this.check(index))
    const chunk = this.byEnd.get(index)
    if (chunk) chunk.outro += content
    else this.intro += content
    return this
  }

  /** Inserts at `index`, after what is already inserted there; it stays with the text that starts at `index`. */
  appendRight(index: number, content: string): this {
    this.split(this.check(index))
    const chunk = this.byStart.get(index)
    if (chunk) chunk.intro += content
    else this.outro += content
    return this
  }

  /** As `appendRight`, but before what is already attached to the text that starts at `index`. */
  prependRight(index: number, content: string): this {
    this.split(this.check(index))
    const chunk = this.byStart.get(index)
    if (chunk) chunk.intro = content + chunk.intro
    else this.outro = content + this.outro
    return this
  }

  /** Replaces `start`–`end` with `content`, and drops what was inserted inside it and at its edges. */
  overwrite(start: number, end: number, content: string): this {
    this.check(start)
    this.check(end)
    if (start >= end)
      throw new RangeError(`overwrite needs a non-empty range, not ${start}–${end}: insert instead`)
    this.split(start)
    this.split(end)
    const first = this.byStart.get(start)
    if (!first) throw new Error(`no chunk starts at ${start}`)
    for (let chunk = first.next; chunk && chunk.start < end; chunk = chunk.next)
      chunk.edit('', false)
    first.edit(content, false)
    return this
  }

  /** Removes `start`–`end` with what was inserted inside it; what was inserted at its edges stays. */
  remove(start: number, end: number): this {
    if (start === end) return this
    this.check(start)
    this.check(end)
    if (start > end) throw new RangeError(`remove needs start ≤ end, not ${start}–${end}`)
    this.split(start)
    this.split(end)
    for (let chunk = this.byStart.get(start); chunk; ) {
      if (chunk.start > start) chunk.intro = ''
      if (chunk.end < end) chunk.outro = ''
      chunk.edit('', true)
      chunk = end > chunk.end ? this.byStart.get(chunk.end) : undefined
    }
    return this
  }

  /** The edited text. */
  toString(): string {
    let out = this.intro
    for (let chunk: Chunk | undefined = this.first; chunk; chunk = chunk.next)
      out += chunk.toString()
    return out + this.outro
  }

  private check(index: number): number {
    if (!Number.isInteger(index) || index < 0 || index > this.original.length)
      throw new RangeError(`index ${index} is outside 0–${this.original.length}`)
    return index
  }

  /** Makes `index` a chunk boundary. */
  private split(index: number): void {
    if (this.byStart.has(index) || this.byEnd.has(index)) return
    const forward = index > this.searched.end
    for (let chunk: Chunk | undefined = this.searched; chunk; ) {
      if (chunk.start < index && index < chunk.end) {
        if (chunk.edited && chunk.content.length > 0)
          throw new Error(
            `cannot insert at ${index}: it is inside ${chunk.start}–${chunk.end}, which was overwritten`,
          )
        const after = chunk.split(index)
        this.byEnd.set(index, chunk)
        this.byStart.set(index, after)
        this.byEnd.set(after.end, after)
        this.searched = chunk
        return
      }
      chunk = forward ? chunk.next : chunk.previous
    }
  }
}
