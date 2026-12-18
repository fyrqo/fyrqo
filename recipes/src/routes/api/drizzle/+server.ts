import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { typebox, valibot, zod } from '../../../drizzle.ts'

const preview = ({ title }: { title: string }) => json({ title: title.trim() })

// One verb per schema so a single test app can exercise all three.
export const POST = route({ body: zod }, (_ctx, { body }) => preview(body))
export const PUT = route({ body: valibot }, (_ctx, { body }) => preview(body))
export const PATCH = route({ body: typebox }, (_ctx, { body }) => preview(body))
