import { json } from 'fyrqo/server'

export const GET = () => json([{ slug: 'hello', title: 'Hello' }])
