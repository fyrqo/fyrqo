import type { Database } from 'fyrqo/server'
export function postgres(options: { url: string }): Database
