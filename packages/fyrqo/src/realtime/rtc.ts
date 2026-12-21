/**
 * WebRTC over a channel: offers, answers and ICE candidates travel as `signal` events, so two
 * browsers (or a browser and a Tauri app) open a peer connection with typed DataChannels.
 * The channel relays them with one handler:
 *   export function signal(conn, msg) { conn.to(`conn:${msg.to}`).emit('signal', { from: conn.id, data: msg.data }) }
 */

import { REALTIME_MAX_QUEUED_BYTES } from '#config/defaults'

/** Where `peer` connects to, and how. */
export interface PeerOptions {
  /** The other connection's id (`connection.id` on its side). */
  to: string
  /** This side starts the offer. */
  initiator: boolean
  rtc?: RTCConfiguration
  /** Event name used for signalling. Default `signal`. */
  event?: string
  /** Abort to detach signalling and close the peer, also when leaving a page or shutting down a host. */
  signal?: AbortSignal
  /** Negotiation failures close this peer and are reported here. */
  onError?: (error: unknown) => void
  /** Maximum bytes of pending signalling, including ICE received before SDP. */
  maxQueuedBytes?: number
}

type Signal = {
  from: string
  data: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }
}

/**
 * What `peer` needs of a channel connection: its signalling event, sent and received. Every `Connection` has it,
 * whatever its contract (the channel relays the event as it is).
 */
interface Signalling {
  emit(event: string, data: { to: string; data: Signal['data'] }): void
  on(event: string, fn: (msg: Signal) => void): unknown
}

type PeerEngine = Pick<
  RTCPeerConnection,
  'signalingState' | 'onicecandidate' | 'onnegotiationneeded' | 'close'
> & {
  readonly localDescription?: RTCSessionDescriptionInit | null
  createOffer(): Promise<RTCSessionDescriptionInit>
  createAnswer(): Promise<RTCSessionDescriptionInit>
  setLocalDescription(sdp: RTCSessionDescriptionInit): Promise<void>
  setRemoteDescription(sdp: RTCSessionDescriptionInit): Promise<void>
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>
}

/** Signal an existing browser or host-native WebRTC engine, preserving its concrete type. */
export function peer<T extends PeerEngine>(
  conn: Signalling,
  options: PeerOptions & { connection: T },
): T
/** Open a browser WebRTC connection with offers, answers and ICE relayed by the channel. */
export function peer(conn: Signalling, options: PeerOptions): RTCPeerConnection
export function peer(
  conn: Signalling,
  options: PeerOptions & { connection?: PeerEngine },
): PeerEngine {
  const event = options.event ?? 'signal'
  const max = options.maxQueuedBytes ?? REALTIME_MAX_QUEUED_BYTES
  if (!Number.isSafeInteger(max) || max <= 0) throw new RangeError('Invalid peer queue limit')
  const pc = options.connection ?? new RTCPeerConnection(options.rtc)
  const encoder = new TextEncoder()
  let stopped = false
  let unsubscribe: unknown
  let remote = false
  let queued = 0
  let work = Promise.resolve()
  const early: { candidate: RTCIceCandidateInit; bytes: number }[] = []
  const stop = (): void => {
    if (stopped) return
    stopped = true
    options.signal?.removeEventListener('abort', stop)
    if (typeof unsubscribe === 'function') unsubscribe()
    early.length = 0
    pc.onicecandidate = null
    pc.onnegotiationneeded = null
    pc.close()
  }
  const failure = (e: unknown): void => {
    if (stopped) return
    stop()
    options.onError?.(e)
  }
  const active = () => !stopped && pc.signalingState !== 'closed'
  const send = (data: Signal['data']): void => {
    if (active()) conn.emit(event, { to: options.to, data })
  }
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ candidate: e.candidate.toJSON() })
  }
  const describe = async (sdp: RTCSessionDescriptionInit) => {
    if (!active()) return
    await pc.setLocalDescription(sdp)
    send({ sdp: pc.localDescription ?? sdp })
  }
  const handle = async (data: Signal['data'], bytes: number): Promise<void> => {
    if (!active()) return
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp)
      remote = true
      for (const entry of early) {
        if (!active()) return
        await pc.addIceCandidate(entry.candidate)
        queued -= entry.bytes
      }
      early.length = 0
      if (data.sdp.type === 'offer' && active()) await describe(await pc.createAnswer())
    } else if (data.candidate) {
      if (!remote) {
        early.push({ candidate: data.candidate, bytes })
        return
      }
      await pc.addIceCandidate(data.candidate)
    }
    queued -= bytes
  }
  unsubscribe = conn.on(event, (msg) => {
    if (!active() || msg?.from !== options.to || !msg.data) return
    const bytes = encoder.encode(JSON.stringify(msg.data)).length
    queued += bytes
    if (queued > max) return failure(new RangeError('WebRTC signalling queue exceeded'))
    // Preserve arrival order even when applying remote SDP takes longer than the next ICE message.
    work = work.then(() => handle(msg.data, bytes)).catch(failure)
  })
  if (options.initiator)
    pc.onnegotiationneeded = () => {
      work = work
        .then(async () => {
          if (active()) await describe(await pc.createOffer())
        })
        .catch(failure)
    }
  if (options.signal?.aborted) stop()
  else options.signal?.addEventListener('abort', stop, { once: true })
  return pc
}
