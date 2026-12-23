import { Database } from 'bun:sqlite'

/** SQLite in memory answers in place of a Postgres. */
export function postgres() {
  const db = new Database(':memory:')
  return {
    dialect: 'sqlite',
    query: async (sql, params = []) => db.query(sql).all(...params),
    async run(sql, params = []) {
      const { changes, lastInsertRowid } = db.query(sql).run(...params)
      return { changes, lastInsertRowid: Number(lastInsertRowid) }
    },
  }
}
