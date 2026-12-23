import { json, type RequestContext } from 'fyrqo/server'
import { publicProduct } from '../../../../lib/products.ts'

export const GET = async (ctx: RequestContext) => json(await publicProduct(String(ctx.params.id)))
