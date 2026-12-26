/**
 * What a program beside the server writes to standard error (RFC 0046). After a call that may have written something it
 * writes a mark: what stands before one is of calls that are over, and is shown. What follows is of the call that it has,
 * and can be why it stops. `crates/fyrqo-server/src/beside/said.rs` does the same for the Rust server.
 */
import { DUORYN_MARK, DUORYN_SAID } from '#config/defaults-duoryn'

export class Said {
  #kept = ''

  /** `show` gets what belongs to no stop. */
  constructor(private readonly show: (text: string) => void) {}

  /** What has not been shown. */
  get kept(): string {
    return this.#kept
  }

  add(text: string): void {
    // The mark can come in two pieces.
    const from = Math.max(0, this.#kept.length - DUORYN_MARK.length + 1)
    this.#kept += text
    const at = this.#kept.slice(from).lastIndexOf(DUORYN_MARK)
    if (at >= 0) {
      this.show(this.#kept.slice(0, from + at).replaceAll(DUORYN_MARK, ''))
      this.#kept = this.#kept.slice(from + at + DUORYN_MARK.length)
    }
    if (this.#kept.length > DUORYN_SAID) this.#shorten()
  }

  /** Shows the older half and more, so that this is not done again for each line. */
  #shorten(): void {
    const newest = this.#kept.length - DUORYN_SAID / 2
    // Between two lines, or in a line that is longer than all of this, but never in a character.
    const line = this.#kept.lastIndexOf('\n', newest - 1) + 1
    const pair = (this.#kept.codePointAt(newest - 1) ?? 0) > 0xffff
    const cut = line || (pair ? newest - 1 : newest)
    this.show(this.#kept.slice(0, cut))
    this.#kept = this.#kept.slice(cut)
  }

  /** Shows the rest. */
  end(): void {
    this.show(this.#kept)
    this.#kept = ''
  }
}
