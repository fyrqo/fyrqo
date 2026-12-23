//! One UDP socket and a native WebRTC engine for an authenticated peer.
//! The application owns signalling and the lifetime of each peer. Poll [`Peer::next_event`]
//! alongside the app's channel receiver. Dropping a peer closes its socket and all state.

#![forbid(unsafe_code)]

use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io::{self, ErrorKind};
use std::net::SocketAddr;
use std::time::Instant;
pub use str0m as engine;
use str0m::change::{SdpAnswer, SdpApi, SdpOffer, SdpPendingOffer};
use str0m::channel::ChannelId;
use str0m::media::{Mid, Writer};
use str0m::net::{Protocol, Receive, Transmit};
use str0m::{Candidate, Event, Input, Output, Rtc, RtcConfig, RtcError};
use tokio::net::UdpSocket;

/// Caller-selected upper bounds for one peer. Configure the engine's SCTP limits on `RtcConfig`.
pub struct Limits {
    /// Total inbound SDP and trickle ICE text across this peer's lifetime.
    pub signal_bytes: usize,
    /// Combined number of buffered application events and outbound UDP packets.
    pub pending_items: usize,
    /// Largest UDP payload to accept, in bytes. Larger packets are discarded.
    pub datagram_bytes: u16,
}

/// A native WebRTC endpoint. str0m handles ICE, DTLS, SRTP, RTP and data channels.
pub struct Peer {
    socket: UdpSocket,
    local: SocketAddr,
    allowed: Box<dyn Fn(SocketAddr) -> bool + Send + Sync>,
    rtc: Rtc,
    pending: Option<SdpPendingOffer>,
    /// The other side's last offer crossed one of this peer.
    ignored: bool,
    /// The other side has described itself.
    remote: bool,
    limits: Limits,
    packets: VecDeque<Transmit>,
    events: VecDeque<Event>,
    input: Vec<u8>,
    deadline: Instant,
}

fn invalid() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "invalid WebRTC signal or negotiation state")
}

fn failure(error: RtcError) -> io::Error {
    io::Error::other(error.to_string())
}

impl Peer {
    /// Advertise the bound socket as the host candidate. Use a concrete IP, never a wildcard.
    /// The application must authorize both inbound and outbound addresses, including ICE checks.
    pub fn new(
        socket: UdpSocket,
        config: RtcConfig,
        limits: Limits,
        allowed: impl Fn(SocketAddr) -> bool + Send + Sync + 'static,
    ) -> io::Result<Self> {
        let local = socket.local_addr()?;
        if limits.pending_items == 0
            || limits.signal_bytes == 0
            || limits.datagram_bytes == 0
            || local.ip().is_unspecified()
            || config.rtp_mode()
            || !config.fingerprint_verification()
        {
            return Err(io::Error::new(ErrorKind::InvalidInput, "invalid WebRTC limits, address or engine settings"));
        }
        let candidate = Candidate::host(local, Protocol::Udp).map_err(|_| invalid())?;
        let now = Instant::now();
        let mut rtc = config.build(now);
        rtc.add_local_candidate(candidate).ok_or_else(invalid)?;
        let mut peer = Self {
            socket,
            local,
            allowed: Box::new(allowed),
            rtc,
            pending: None,
            ignored: false,
            remote: false,
            input: vec![0; usize::from(limits.datagram_bytes) + 1],
            limits,
            packets: VecDeque::new(),
            events: VecDeque::new(),
            deadline: now,
        };
        peer.drain()?;
        Ok(peer)
    }

    /// Start negotiation by adding media or data channels. The JSON value is a `signal.data`
    /// payload for the other peer. Retain the returned media and channel IDs for writing.
    pub fn offer<T>(&mut self, change: impl FnOnce(&mut SdpApi<'_>) -> T) -> io::Result<(Value, T)> {
        if self.pending.is_some() {
            return Err(invalid());
        }
        let mut api = self.rtc.sdp_api();
        let result = change(&mut api);
        let pair = api.apply();
        self.drain()?;
        let (offer, pending) = pair.ok_or_else(invalid)?;
        self.pending = Some(pending);
        Ok((json!({ "sdp": offer }), result))
    }

    /// Apply a verified peer's `signal.data` from `fyrqo/realtime`. Relay any returned answer
    /// to the same authorized peer. The engine handles trickle ICE, including early candidates.
    /// An offer that crosses one of this peer gets no answer: `peer()` in a browser, with
    /// `initiator: false`, takes it back, answers this peer's and offers again.
    pub fn signal(&mut self, data: &Value) -> io::Result<Option<Value>> {
        let (kind, text) = match (data.get("sdp"), data.get("candidate")) {
            (Some(sdp), None) => {
                let kind = sdp["type"].as_str().ok_or_else(invalid)?;
                if !matches!(kind, "offer" | "answer") {
                    return Err(invalid());
                }
                (kind, sdp["sdp"].as_str().ok_or_else(invalid)?)
            }
            (None, Some(ice)) => ("candidate", ice["candidate"].as_str().ok_or_else(invalid)?),
            _ => return Err(invalid()),
        };
        self.limits.signal_bytes = self.limits.signal_bytes.checked_sub(text.len()).ok_or_else(invalid)?;
        if kind != "candidate" {
            self.ignored = kind == "offer" && self.pending.is_some();
        }
        // Before the first exchange its candidates stand for nothing, either. Later ones may be for the connection there
        // is: the engine tells them apart.
        if self.ignored && (kind == "offer" || !self.remote) {
            return Ok(None);
        }
        let answer = match kind {
            "offer" => {
                let offer = SdpOffer::from_sdp_string(text).map_err(|_| invalid())?;
                let answer = self.rtc.sdp_api().accept_offer(offer).map_err(|_| invalid())?;
                Some(json!({ "sdp": answer }))
            }
            "answer" => {
                let answer = SdpAnswer::from_sdp_string(text).map_err(|_| invalid())?;
                let pending = self.pending.take().ok_or_else(invalid)?;
                self.rtc.sdp_api().accept_answer(pending, answer).map_err(|_| invalid())?;
                None
            }
            "candidate" => {
                // Browsers may hide a host address behind mDNS. Never resolve a peer-provided
                // name. Keep negotiating with subsequent numeric candidates.
                let mdns = text.split_ascii_whitespace().nth(4).is_some_and(|host| host.ends_with(".local"));
                if !text.is_empty() && !mdns {
                    let candidate = Candidate::from_sdp_string(text).map_err(|_| invalid())?;
                    if candidate.proto() == Protocol::Udp && (self.allowed)(candidate.addr()) {
                        self.rtc.add_remote_candidate(candidate);
                    }
                }
                None
            }
            _ => return Err(invalid()),
        };
        self.remote |= kind != "candidate";
        self.drain()?;
        Ok(answer)
    }

    /// Send data over a negotiated channel. `false` means SCTP backpressure, never silent success.
    pub fn send_data(&mut self, id: ChannelId, binary: bool, data: &[u8]) -> io::Result<bool> {
        let result = self.rtc.channel(id).ok_or_else(invalid)?.write(binary, data);
        self.drain()?;
        result.map_err(failure)
    }

    /// Write one encoded audio or video frame, or request a keyframe, using negotiated payloads.
    pub fn media<T>(&mut self, mid: Mid, write: impl FnOnce(Writer<'_>) -> Result<T, RtcError>) -> io::Result<T> {
        let result = write(self.rtc.writer(mid).ok_or_else(invalid)?);
        self.drain()?;
        result.map_err(failure)
    }

    // str0m must reach Timeout after each mutation. Keep pending packets across select! cancellation.
    fn drain(&mut self) -> io::Result<()> {
        loop {
            let output = self.rtc.poll_output().map_err(failure)?;
            if let Output::Timeout(at) = output {
                self.deadline = at;
                return Ok(());
            }
            if self.events.len() + self.packets.len() >= self.limits.pending_items {
                self.rtc.disconnect();
                return Err(io::Error::other("WebRTC peer queue exhausted"));
            }
            match output {
                Output::Transmit(packet) if packet.proto == Protocol::Udp && (self.allowed)(packet.destination) => {
                    self.packets.push_back(packet);
                }
                Output::Event(event) => self.events.push_back(event),
                _ => {}
            }
        }
    }

    /// Send pending datagrams. `next_event` calls this automatically.
    pub async fn flush(&mut self) -> io::Result<()> {
        while let Some(packet) = self.packets.front() {
            self.socket.send_to(&packet.contents, packet.destination).await?;
            self.packets.pop_front();
        }
        Ok(())
    }

    /// Drive the socket and timers until a media, data or connection event arrives.
    /// Cancellation safe in `tokio::select!`. Use a caller-controlled lifetime and drop on errors.
    pub async fn next_event(&mut self) -> io::Result<Event> {
        loop {
            self.flush().await?;
            if let Some(event) = self.events.pop_front() {
                return Ok(event);
            }
            let input = tokio::select! {
                biased;
                _ = tokio::time::sleep_until(self.deadline.into()) => Input::Timeout(Instant::now()),
                result = self.socket.recv_from(&mut self.input) => {
                    let (size, source) = result?;
                    if size == self.input.len() || !(self.allowed)(source) { continue; }
                    let Ok(contents) = self.input[..size].try_into() else { continue; };
                    Input::Receive(Instant::now(), Receive { proto: Protocol::Udp, source, destination: self.local, contents })
                }
            };
            if self.rtc.accepts(&input) {
                self.rtc.handle_input(input).map_err(failure)?;
                self.drain()?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use str0m::format::Codec;
    use str0m::media::{Direction, MediaKind};

    async fn socket() -> UdpSocket {
        UdpSocket::bind("127.0.0.1:0").await.unwrap()
    }

    fn limits() -> Limits {
        Limits { signal_bytes: 65536, pending_items: 256, datagram_bytes: 2500 }
    }

    #[tokio::test]
    async fn malformed_signals_or_unbounded_settings_fail_closed() {
        assert!(
            Peer::new(socket().await, RtcConfig::new(), Limits { pending_items: 0, ..limits() }, |_| false).is_err()
        );
        assert!(Peer::new(socket().await, RtcConfig::new().set_rtp_mode(true), limits(), |_| false).is_err());
        let insecure = RtcConfig::new().set_fingerprint_verification(false);
        assert!(Peer::new(socket().await, insecure, limits(), |_| false).is_err());
        let mut peer = Peer::new(socket().await, RtcConfig::new(), limits(), |_| false).unwrap();
        for data in [
            json!({}),
            json!({"sdp": {}, "candidate": {}}),
            json!({"sdp": {"type":"answer", "sdp":"bad"}}),
            json!({"sdp": {"type":"offer", "sdp":"x".repeat(limits().signal_bytes + 1)}}),
            json!({"candidate":{"candidate":"bogus"}}),
        ] {
            assert_eq!(peer.signal(&data).unwrap_err().kind(), ErrorKind::InvalidData);
        }
        assert!(peer.signal(&json!({"candidate":{"candidate":""}})).unwrap().is_none());
        let mdns = json!({"candidate":{"candidate":"candidate:1 1 udp 2113929471 host.local 10100 typ host"}});
        assert!(peer.signal(&mdns).unwrap().is_none());
    }

    #[tokio::test]
    async fn an_offer_that_crosses_one_of_this_peer_is_taken_back_by_the_other_side() {
        let new = |socket| Peer::new(socket, RtcConfig::new(), limits(), |_| true).unwrap();
        // The browser's offer, which it takes back: it is then as if it had never made one.
        let (offer, _) = new(socket().await).offer(|api| api.add_channel("theirs".into())).unwrap();
        let (mut server, mut browser) = (new(socket().await), new(socket().await));
        let (own, _) = server.offer(|api| api.add_channel("ours".into())).unwrap();
        assert_eq!(server.signal(&offer).unwrap(), None);
        let theirs = json!({ "candidate": { "candidate": "candidate:1 1 udp 2113929471 127.0.0.1 9 typ host" } });
        assert_eq!(server.signal(&theirs).unwrap(), None);

        let answer = browser.signal(&own).unwrap().unwrap();
        assert_eq!(server.signal(&answer).unwrap(), None);
        // Its next offer finds nothing in its way.
        let (offer, _) =
            browser.offer(|api| api.add_media(MediaKind::Video, Direction::SendOnly, None, None, None)).unwrap();
        let answer = server.signal(&offer).unwrap().unwrap();
        assert_eq!(browser.signal(&answer).unwrap(), None);
    }

    #[tokio::test]
    async fn an_address_that_comes_after_a_crossing_offer_is_tried() {
        let new = |socket| Peer::new(socket, RtcConfig::new(), limits(), |_| true).unwrap();
        let (mut server, mut browser) = (new(socket().await), new(socket().await));
        let (own, _) = server.offer(|api| api.add_channel("ours".into())).unwrap();
        let answer = browser.signal(&own).unwrap().unwrap();
        server.signal(&answer).unwrap();
        // Both add something in the same moment, while the browser still finds addresses.
        server.offer(|api| api.add_media(MediaKind::Audio, Direction::SendOnly, None, None, None)).unwrap();
        let (crossing, _) =
            browser.offer(|api| api.add_media(MediaKind::Video, Direction::SendOnly, None, None, None)).unwrap();
        assert_eq!(server.signal(&crossing).unwrap(), None);
        let relay = socket().await;
        let port = relay.local_addr().unwrap().port();
        let late = json!({ "candidate": { "candidate": format!("candidate:7 1 udp 99 127.0.0.1 {port} typ host") } });
        assert_eq!(server.signal(&late).unwrap(), None);
        let mut knock = [0; 1500];
        tokio::select! {
            asked = relay.recv_from(&mut knock) => assert_eq!(asked.unwrap().1, server.local),
            () = async { while server.next_event().await.is_ok() {} } => panic!("the peer ended"),
            () = tokio::time::sleep(Duration::from_secs(5)) => panic!("the address was not tried"),
        }
    }

    #[tokio::test]
    async fn loopback_peers_exchange_sctp_messages_and_encoded_audio() {
        let (a, b) = (socket().await, socket().await);
        let (left, right) = (a.local_addr().unwrap(), b.local_addr().unwrap());
        let mut sender = Peer::new(a, RtcConfig::new(), limits(), move |addr| addr == right).unwrap();
        let mut receiver = Peer::new(b, RtcConfig::new(), limits(), move |addr| addr == left).unwrap();
        let (offer, (mid, id)) = sender
            .offer(|api| {
                (
                    api.add_media(MediaKind::Audio, Direction::SendOnly, None, None, None),
                    api.add_channel("updates".into()),
                )
            })
            .unwrap();
        assert!(sender.offer(|_| ()).is_err());
        let answer = receiver.signal(&offer).unwrap().unwrap();
        assert!(sender.signal(&answer).unwrap().is_none());
        const SILENCE: [u8; 3] = [0xf8, 0xff, 0xfe];
        let (mut message, mut audio) = (false, false);
        tokio::time::timeout(Duration::from_secs(15), async {
            while !(message && audio) {
                tokio::select! {
                    event = sender.next_event() => {
                        if let Event::ChannelOpen(open, _) = event.unwrap() {
                            assert_eq!(open, id);
                            assert!(sender.send_data(id, false, b"hello").unwrap());
                            for i in 1..=8 {
                                sender.media(mid, |writer| {
                                    let pt = writer.payload_params().find(|p| p.spec().codec == Codec::Opus).unwrap().pt();
                                    writer.write(pt, Instant::now(), Duration::from_millis(i * 20).into(), SILENCE)
                                }).unwrap();
                            }
                        }
                    }
                    event = receiver.next_event() => match event.unwrap() {
                        Event::ChannelData(frame) => {
                            assert_eq!(frame.data, b"hello");
                            message = true;
                        }
                        Event::MediaData(frame) => {
                            assert_eq!(frame.data.as_ref(), SILENCE);
                            audio = true;
                        }
                        _ => {}
                    }
                }
            }
        }).await.unwrap();
    }
}
