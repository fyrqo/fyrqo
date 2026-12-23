/** What a host knows of the way to a client. */
export interface Way {
  /** Bytes that wait to be sent. */
  readonly bufferedAmount?: number
  /** Calls `fn` once, when some of them have gone. A host that hears nothing of that has none. */
  drained?(fn: () => void): void
}

/**
 * Whether there is room for an answer to the client's next message. While there is none, that message waits. So the
 * client's own calls never fill its queue, however many it sends at once. The Rust side is
 * `crates/fyrqo/src/realtime/outgoing.rs`.
 */
export class Room {
  private way: Way | undefined
  private goOn: (() => void) | undefined
  /** `most`: how many bytes may wait for the client when its next message gets its turn. */
  constructor(private readonly most: number) {}

  /** The client is there. */
  begin(way: Way | undefined): void {
    this.way = way
  }

  /** The client has left. Nothing waits for it to take something. */
  end(): void {
    this.way = undefined
    this.goOn?.()
  }

  get full(): boolean {
    return this.way?.drained !== undefined && (this.way.bufferedAmount ?? 0) > this.most
  }

  /** Resolves when the client has taken something, or has left. */
  taken(): Promise<void> {
    return new Promise((resolve) => {
      this.goOn = resolve
      this.way?.drained?.(resolve)
    })
  }
}
