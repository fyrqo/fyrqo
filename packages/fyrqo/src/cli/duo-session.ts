/** The sessions of an app in the main of its server in Duoryn (`session.duo`): their keys, and when their cookie is written. */
import { number, PLAIN, text } from '#compiler/duoryn'
import { COOKIE_MAX_BYTES } from '#config/defaults'
import { SESSION_COOKIE_REST } from '#server'
import type { SessionConfig } from './duo-routes.ts'

/** The constant of the main with the keys of the sessions. */
export const SESSION_KEYS = 'SESSION_KEYS'
const SESSION = 'SESSION'

/** Its constants, and the function that puts the cookie of the session on an answer. */
export const sessionCode = ({
  cookie,
  maxAge,
  idle,
  secretEnv,
}: SessionConfig): string => `private const ${SESSION_KEYS}: List<Bytes> uses env = sessionKeys(${text(secretEnv)})
private const ${SESSION} = Keeping { cookie: ${text(cookie)}, maxAge: ${number(maxAge)}, idle: ${number(idle)}, rest: ${text(SESSION_COOKIE_REST)}, most: ${COOKIE_MAX_BYTES} }

/// The answer with the cookie of a session that has changed. None: the JavaScript has to say why it can't be written.
private fn remembered(route: Int, asked: Asked, made: Answer) -> Option<Answer> uses clock, console, env, net, random, workspace {
    match withSession(made, asked, ${SESSION_KEYS}, ${SESSION}) {
        Some(done) { return Some(toRouter(asked, done.answer, done.other)) }
        None { return if hasDone() { Some(thrown(route, ${text(`${PLAIN}The session makes a cookie that is larger than browsers take.`)})) } else { None<Answer>() } }
    }
}

`

/** Reads the session of the request. The JavaScript gets the request when it has to look. */
export const visitCode = (seen: string): string =>
  `    match visitOf(${SESSION_KEYS}, ${SESSION}) { Some(visit) { asked.visit = visit } None { return inTurn(request, ${seen}) } }
`

/** The code that answers with `made`: what \`then\` makes of it, with the cookie of the session when the app has sessions. */
export const answering = (
  sessions: boolean,
  route: string,
  made: string,
  seen: string,
  then: (answer: string) => string,
): string =>
  sessions
    ? `match remembered(${route}, asked, ${made}) { Some(whole) { ${then('whole')} } None { return inTurn(request, ${seen}) } }`
    : then(`toRouter(asked, ${made}, false)`)
