/**
 * What a channel sends, compared with its contract: a call's reply and the events, as an endpoint's answers are with
 * their `responses` (`api.validateResponses`: on in `fyrqo dev` and tests). The Rust runtime does the same, with the
 * same words (`crates/fyrqo/src/realtime/check.rs`).
 */
import { type Issue, resolveSchema, type Schema } from '#openapi'
import type { Contract } from './channel.ts'

export interface Comparison {
  /** The problem of a reply that breaks its schema, also in the log. `undefined`: it is as the contract says. */
  reply(call: string, value: unknown): Promise<{ detail: string; issues: Issue[] } | undefined>
  /** Nobody waits for the answer to an event: it goes out all the same, and the log says what is wrong with it. */
  event(event: string, value: unknown): void
}

/** What is wrong with `value`, as the client gets it. */
async function misfits(schema: Schema<unknown> | undefined, value: unknown): Promise<Issue[]> {
  if (!schema) return []
  const { check, optional } = resolveSchema(schema)
  if (value === undefined && optional()) return []
  return (await check(JSON.parse(JSON.stringify(value ?? null)), '', false)).issues
}

const say = (detail: string, issues: readonly Issue[]): void =>
  console.error(
    `[fyrqo] ${[detail, ...issues.map((i) => `  ${i.path || '/'}: ${i.message}`)].join('\n')}`,
  )

/** The comparison of `channel` with its contract, when the app asks for it and the channel has one. */
export function comparison(
  asked: boolean | undefined,
  channel: string,
  contract: Contract | undefined,
): Comparison | undefined {
  if (!asked || !contract) return undefined
  return {
    async reply(call, value) {
      const issues = await misfits(contract.rpc[call]?.output, value)
      if (issues.length === 0) return undefined
      const detail = `The reply to "${call}" of channel ${channel} does not match its schema.`
      say(detail, issues)
      return { detail, issues }
    },
    event(event, value) {
      if (!Object.hasOwn(contract.server, event))
        return say(`Channel ${channel} sends "${event}", an event its contract does not name.`, [])
      misfits(contract.server[event], value).then(
        (issues) => {
          if (issues.length > 0)
            say(`The event "${event}" of channel ${channel} does not match its schema.`, issues)
        },
        // It has no JSON form, and fails where it is sent.
        () => {},
      )
    },
  }
}
