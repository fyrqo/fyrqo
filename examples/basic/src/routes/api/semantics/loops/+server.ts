import { error, json, type RequestContext } from 'fyrqo/server'

const isPrime = (n: number): boolean => {
  for (let i = 2; i * i <= n; i++) if (n % i === 0) return false
  return n > 1
}

/** Fails the first times it is asked, as a service does that is not up yet. */
async function ask(attempt: number, up: number): Promise<string> {
  if (attempt < up) throw new Error(`attempt ${attempt}`)
  return `answered at ${attempt}`
}

/** Loops that count, wait, are left early and go on after an error: the same on both runtimes. */
export async function GET(ctx: RequestContext) {
  const text = ctx.url.searchParams.get('text') ?? 'a,b,,😀c'
  const up = Number(ctx.url.searchParams.get('up') ?? 2)
  let commas = 0
  for (let i = 0; i < text.length; i++) if (text[i] === ',') commas++
  let primes: number[] = []
  for (let n = 0; primes.length < 10; n++) {
    if (!isPrime(n)) continue
    primes = [...primes, n]
  }
  let answer = ''
  let failed = ''
  for (let attempt = 0; ; attempt++) {
    if (attempt > 4) throw error(503, `Not up after ${attempt} attempts`)
    try {
      answer = await ask(attempt, up)
      break
    } catch (e) {
      failed += `${(e as Error).message};`
    }
  }
  let halvings = 0
  let left = text.length
  do {
    left = Math.floor(left / 2)
    halvings++
  } while (left > 0)
  return json({ commas, primes, answer, failed, halvings, length: text.length })
}
