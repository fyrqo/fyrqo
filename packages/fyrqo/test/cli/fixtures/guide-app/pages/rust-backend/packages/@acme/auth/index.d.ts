/** A package for signing in that answers requests by itself, as the guide shows one. */
export function createAuth(options: { secret: string }): {
  handler(request: Request): Promise<Response>
}
