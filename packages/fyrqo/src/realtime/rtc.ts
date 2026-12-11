/**
 * WebRTC over a channel: offers, answers and ICE candidates travel as `signal` events, so two
 * browsers (or a browser and a Tauri app) open a peer connection with typed DataChannels.
 * The channel relays them with one handler:
 *   export function signal(conn, msg) { conn.to(`conn:${msg.to}`).emit('signal', { from: conn.id, data: msg.data }) }
 */
import type { Connection } from './client.ts'

export interface PeerOptions {
  /** The other connection's id (`connection.id` on its side). */
  to: string
  /** This side starts the offer. */
  initiator: boolean
  rtc?: RTCConfiguration
  /** Event name used for signalling. Default `signal`. */
  event?: string
}

type Signal = {
  from: string
  data: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }
}

/**
 * Opens a WebRTC connection to another connection of the channel. Offers, answers and ICE candidates travel as
 * the channel's `signal` events.
 */
// biome-ignore lint/suspicious/noExplicitAny: works with any contract that has a `signal` event.
export function peer(conn: Connection<any>, options: PeerOptions): RTCPeerConnection {
  const event = options.event ?? 'signal'
  const pc = new RTCPeerConnection(options.rtc)
  const send = (data: Signal['data']): void =>
    (conn as unknown as { emit: (e: string, d: unknown) => void }).emit(event, {
      to: options.to,
      data,
    })
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ candidate: e.candidate.toJSON() })
  }
  ;(conn as unknown as { on: (e: string, fn: (d: Signal) => void) => void }).on(
    event,
    async (msg) => {
      if (msg.from !== options.to) return
      if (msg.data.sdp) {
        await pc.setRemoteDescription(msg.data.sdp)
        if (msg.data.sdp.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer())
          send({ sdp: pc.localDescription?.toJSON() as RTCSessionDescriptionInit })
        }
      } else if (msg.data.candidate) await pc.addIceCandidate(msg.data.candidate)
    },
  )
  if (options.initiator)
    pc.onnegotiationneeded = async () => {
      await pc.setLocalDescription(await pc.createOffer())
      send({ sdp: pc.localDescription?.toJSON() as RTCSessionDescriptionInit })
    }
  return pc
}
