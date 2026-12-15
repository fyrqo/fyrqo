import type { Drivers } from 'fyrqo/server'

/** A database of the app's own: answers every query with what it was asked, and says where its env came from. */
export const drivers = {
  db: ({ env }) => ({
    dialect: 'echo',
    query: async <T,>(sql: string) => [{ sql, home: typeof env.HOME }] as T[],
    run: async () => ({ changes: 0, lastInsertRowid: 0 }),
    hello: () => 'from the driver',
  }),
} satisfies Drivers
