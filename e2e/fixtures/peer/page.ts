import { peer } from '../../../packages/fyrqo/src/realtime/rtc.ts'

type Side = Parameters<typeof peer>[0]
type Message = Parameters<Parameters<Side['on']>[1]>[0]

/** Who turns a camera on, and when: before the call, or while they talk. */
export interface Turn {
  before?: ('ann' | 'bob')[]
  during?: ('ann' | 'bob')[]
}

/** The channel between two visitors: what one sends reaches the other a moment later, in its order. */
function channel(): { ann: Side; bob: Side } {
  type Listener = (msg: Message) => void
  const listeners = { ann: new Set<Listener>(), bob: new Set<Listener>() }
  const side = (me: 'ann' | 'bob', other: 'ann' | 'bob'): Side => ({
    emit(_event, { data }) {
      const text = JSON.stringify({ from: me, data })
      setTimeout(() => {
        for (const listener of listeners[other]) listener(JSON.parse(text))
      }, 5)
    },
    on(_event, fn) {
      listeners[me].add(fn)
      return () => listeners[me].delete(fn)
    },
  })
  return { ann: side('ann', 'bob'), bob: side('bob', 'ann') }
}

function camera(): MediaStreamTrack {
  const canvas = document.createElement('canvas')
  const paint = canvas.getContext('2d')
  setInterval(() => paint?.fillRect(Math.random() * 100, 0, 10, 10), 50)
  const [track] = canvas.captureStream(20).getVideoTracks()
  if (!track) throw new Error('no picture')
  return track
}

/** Ann calls Bob, and says how many pictures each of them got from the other, and what failed. */
async function talk({ before = [], during = [] }: Turn) {
  const { ann, bob } = channel()
  const errors: string[] = []
  const got = { ann: 0, bob: 0 }
  const open = (me: 'ann' | 'bob', to: 'ann' | 'bob', by: Side) => {
    const onError = (error: unknown) => void errors.push(`${me}: ${error}`)
    const connection = peer(by, { to, initiator: me === 'ann', onError })
    connection.ontrack = () => void got[me]++
    return connection
  }
  const sides = { ann: open('ann', 'bob', ann), bob: open('bob', 'ann', bob) }
  const chat = sides.ann.createDataChannel('chat')
  for (const who of before) sides[who].addTrack(camera())
  await new Promise((resolve) => chat.addEventListener('open', resolve))
  for (const who of during) sides[who].addTrack(camera())
  const all = [...before, ...during]
  const expected = { ann: Number(all.includes('bob')), bob: Number(all.includes('ann')) }
  const done = () => got.ann === expected.ann && got.bob === expected.bob
  for (let waited = 0; waited < 5000 && !done() && !errors.length; waited += 20)
    await new Promise((resolve) => setTimeout(resolve, 20))
  // Nothing goes on after that: no offer that nobody answers.
  await new Promise((resolve) => setTimeout(resolve, 200))
  const states = [sides.ann.signalingState, sides.bob.signalingState]
  sides.ann.close()
  sides.bob.close()
  return { got, errors, states }
}

declare global {
  var call: typeof talk
}
globalThis.call = talk
