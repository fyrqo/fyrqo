import { json, type RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const type = ctx.request.headers.get('content-type')?.split(';')[0]
  if (type !== 'multipart/form-data') return json({ text: await ctx.request.text() })
  const form = await ctx.request.formData()
  const file = form.get('file')
  return json({ name: form.get('name'), file: file instanceof File ? await file.text() : null })
}
