# RFC 0035: Native realtime transports and channel contracts

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Motivation

A server can already accept a host-provided WebTransport stream. A self-hosted deployment should
also be able to terminate the session with the same channel checks. Some applications need a
server peer for media or data channels. An integration should be able to discover the event and
RPC formats of selected channels without running the application.

## Design

1. Give `fyrqo-server` a `webtransport` Cargo feature with a dedicated TLS/QUIC listener. Require
   an explicit authority, origin list, admission cap and deadlines. Use the existing application
   channel path, hooks and one ordered bidirectional stream. Reject additional streams and
   datagrams. Keep the accepted-stream API for custom hosts.
2. Add a separate `webrtc` feature. Use str0m for ICE, DTLS, SRTP, RTP and SCTP. The host owns
   the socket, network policy, signalling identities, negotiation and lifetime of each peer.
   Drive media, data and ICE timers in one event loop with bounded pending output. Relay the
   existing `signal.data` objects so a browser or a native peer can participate.
3. Export `asyncapiDocument(contracts, info)` from `fyrqo/realtime`. Generate AsyncAPI 3 from
   selected channel contracts. Describe application events, RPC requests and their correlated
   replies from the server's perspective. The caller controls where to publish the JSON.

## Costs and limits

Both native engines are optional and use established protocol implementations. The default
build and web client acquire no transport dependencies. UDP requires its own routing and
admission policy. Media capture, encoding, conferencing and relay infrastructure belong to
the application. Authorize signalling before considering remote network addresses.

## Verification

Use a pinned ephemeral certificate and loopback QUIC for admission, framing and shutdown tests.
Negotiate two native peers on loopback and exchange an encoded Opus frame and a data message.
Test invalid signals, peer limits, generated message references, stable output and public types.
