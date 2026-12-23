import type { Rules } from 'fyrqo/server'

export const rules = { rateLimit: { limit: 2, window: 3600, key: 'global' } } satisfies Rules
