// Server-only module: must never appear in client JavaScript (checked by e2e/basic.test.ts).
export const SECRET = 'SERVER_ONLY_SECRET_42'
export const visits = (): number => SECRET.length
