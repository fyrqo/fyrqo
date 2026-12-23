/**
 * The visitors of `many-visitors.test.ts`: who each of them is, what they ask `fixtures/visitors` for, and what is
 * wrong with an answer.
 */
import { Agent, type IncomingHttpHeaders, request } from 'node:http'

export const VISITORS = 200
const AT_ONCE = 50
/** What each leaves with a server that keeps what visitors send: a page of text. */
export const PAGE = 20_000

/** Where visitors come in: a port, and connections the next one uses again, as behind a proxy, or `false`. */
export interface Door {
  port: number
  agent: Agent | false
}

interface Answer {
  status: number
  headers: IncomingHttpHeaders
  text: string
}

interface Asked {
  method?: string
  headers?: Record<string, string>
  body?: string
  /** The visitor leaves once the answer has this text. `''`: before the answer starts. */
  until?: string | undefined
}

export function ask(
  { port, agent }: Door,
  path: string,
  { until, body, ...options }: Asked = {},
): Promise<Answer> {
  return new Promise((done, fail) => {
    const answer: Answer = { status: 0, headers: {}, text: '' }
    const leave = (): void => {
      req.destroy()
      done(answer)
    }
    const req = request({ host: '127.0.0.1', port, path, agent, ...options }, (res) => {
      answer.status = res.statusCode ?? 0
      answer.headers = res.headers
      res.setEncoding('utf8')
      res.on('data', (part: string) => {
        answer.text += part
        if (until && answer.text.includes(until)) leave()
      })
      res.on('end', () => done(answer))
      res.on('error', fail)
    })
    req.on('error', fail)
    req.end(body, until === '' ? leave : undefined)
  })
}

/** What is wrong with an answer to `who`: another visitor in it, or something missing that belongs there. */
function wrong(who: string, path: string, answer: Answer, own: readonly string[]): string[] {
  const text = `${answer.status} ${JSON.stringify(answer.headers)}\n${answer.text}`
  const others = new Set(text.match(/guest\d+/g)?.filter((name) => name !== who))
  const what = `${path} for ${who || 'everybody'}`
  return [
    ...[...others].map((other) => `${what} holds ${other}`),
    ...own
      .filter((part) => !text.includes(part))
      .map((part) => `${what} lacks ${part} in\n${text}`),
  ]
}

const LANGUAGES = [
  ['en', 'Welcome back'],
  ['es', 'Hola de nuevo'],
  ['ar', 'مرحبًا بعودتك'],
] as const
const THEMES = ['light', 'dark', 'sepia'] as const

/** Visitor `i`, with a cookie, a language and a theme of its own, and a browser that keeps the cookies it gets. */
export function visitor(door: Door, i: number) {
  const guest = `guest${String(i).padStart(3, '0')}`
  const [locale, welcome] = LANGUAGES[i % LANGUAGES.length] ?? LANGUAGES[0]
  const theme = THEMES[Math.floor(i / LANGUAGES.length) % THEMES.length]
  const jar = new Map([
    ['guest', guest],
    ['fyrqo-locale', locale],
    ['fyrqo-prefs', `theme%3D${theme}`],
  ])
  /** Asks for `path`: what is wrong with the answer, which is for `who` and has to have all of `own`. */
  const get = async (path: string, own: string[], options: Asked = {}, who = guest) => {
    const cookie = [...jar].map((pair) => pair.join('=')).join('; ')
    const headers = { ...options.headers, cookie }
    const answer = await ask(door, path, { ...options, headers })
    for (const line of answer.headers['set-cookie'] ?? []) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? []
      jar.set(name, value)
    }
    return wrong(who, path, answer, own)
  }
  const post = (path: string, own: string[], data: unknown) =>
    get(path, own, {
      method: 'POST',
      headers: { origin: `http://127.0.0.1:${door.port}`, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
  return {
    guest,
    get,
    post,
    /** Gets a session. */
    enter: () => post('/api/enter', ['204'], { guest }),
    /** The live stream, until it has said `until`. */
    listen: (until: string) =>
      get('/_fyrqo/ch/news', [until], { headers: { accept: 'text/event-stream' }, until }),
    /** What a page has in this visitor's language, and in its theme. */
    page: [`<html lang="${locale}"`, welcome],
    theme: `data-theme="${theme}"`,
    me: JSON.stringify({ session: guest, cookie: guest, basket: [guest], locale }),
  }
}

/** One visit: signs in and asks for everything at once. One visitor in four leaves in the middle of all of it. */
async function visit(door: Door, i: number, mixed: boolean): Promise<string[]> {
  const { guest, get, post, enter, listen, page, theme, me } = visitor(door, i)
  const leaves = i % 4 === 3
  const first = [...page, theme, `${guest} ${guest}`]
  const entered = await enter()
  const answers = await Promise.all([
    leaves
      ? get(`/account?note=${guest}`, first, { until: 'on their way' })
      : get(`/account?note=${guest}`, [...first, `Orders of ${guest}`]),
    // One copy for everybody. The browser sets the theme there.
    get('/offers', [...page, 'Offers for everybody'], {}, ''),
    leaves ? get('/api/me', [], { until: '' }) : get('/api/me', [me]),
    listen(leaves ? `"${guest}"` : `later ${guest}`),
    mixed ? post('/api/mixed', [], `${guest} ${'.'.repeat(PAGE)}`) : [],
  ])
  // The session cookie these answers set is still this visitor's.
  const again = leaves ? [] : await get('/api/me', [me])
  return [entered, ...answers, again].flat()
}

/** All visitors come, 50 at a time. What was wrong with their answers. */
export async function crowd(port: number, mixed = false): Promise<string[]> {
  const agent = new Agent({ keepAlive: true })
  const found: string[] = []
  let next = 0
  const lane = async (): Promise<void> => {
    for (let i = next++; i < VISITORS; i = next++)
      found.push(...(await visit({ port, agent }, i, mixed)))
  }
  await Promise.all(Array.from({ length: AT_ONCE }, lane))
  agent.destroy()
  return found
}
