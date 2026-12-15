import { definePlugin } from 'fyrqo/server'

/** The stamp plugin's options: the service it names. */
export interface StampOptions {
  service: string
}

/**
 * A plugin every service lists with its own name: it sets `x-service` on each answer. Shared code (src/lib), so any
 * service may import it. Its Rust half is `stamp` in `services/search/crate`, for the service built for Rust.
 */
export const stamp = (options: StampOptions) =>
  definePlugin({
    name: 'stamp',
    after: ({ response }) => {
      response.headers.set('x-service', options.service)
    },
    rust: { plugin: 'search_server::stamp', options },
  })
