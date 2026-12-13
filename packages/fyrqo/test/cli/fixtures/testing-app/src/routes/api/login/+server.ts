export function POST() {
  return new Response(null, { status: 303, headers: { location: '/api/me', 'set-cookie': 'sid=abc; Path=/; HttpOnly' } })
}
