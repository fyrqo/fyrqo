export function GET({ request }: { request: Request }) {
  return Response.json({ cookie: request.headers.get('cookie') })
}
