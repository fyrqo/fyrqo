/** The parts of `@types/chrome` that the guide's extension uses. */
declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      url?: string
    }
    function sendMessage<M, R>(message: M): Promise<R>
    const onMessage: {
      addListener<M, R>(
        listener: (
          message: M,
          sender: MessageSender,
          answer: (value: R) => void,
        ) => boolean | undefined,
      ): void
    }
  }
  namespace storage {
    const local: {
      get<T>(keys: T): Promise<T>
      set<T>(items: Partial<T>): Promise<void>
    }
  }
}
