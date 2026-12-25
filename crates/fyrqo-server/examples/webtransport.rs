//! One channel, `room`, on the native WebTransport listener, for a page of the origin given as the argument.
//!
//! It makes a certificate for two days. A browser takes one that no authority signed by its hash
//! (`serverCertificateHashes`), which the first line on stdout has, with the port. The lines after it are what the
//! channel's clients did.

use fyrqo::realtime::{Channel, Conn, RealtimeOptions, Transport, handler_fn};
use fyrqo::{App, AppOptions, Value};
use fyrqo_server::Server;
use fyrqo_server::webtransport::{Identity, Listener, Policy};
use std::error::Error;
use std::net::UdpSocket;
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use wtransport::tls::{Certificate, CertificateChain, PrivateKey};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

fn room() -> Channel {
    Channel::new("room")
        .handler(
            "say",
            handler_fn(|_, text| async move {
                // Of a large message its beginning.
                println!("said {}", text.to_js_string().trim_end_matches('x').trim_end());
                Ok(text)
            }),
        )
        // A server that takes no more messages: this one never ends.
        .handler(
            "hang",
            handler_fn(|_, _| async {
                println!("hangs");
                std::future::pending::<()>().await;
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "leave",
            handler_fn(|_: Conn, _| async {
                println!("left");
                Ok(Value::Undefined)
            }),
        )
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let origin = std::env::args().nth(1).ok_or("usage: webtransport <origin of the page>")?;
    let mut params = rcgen::CertificateParams::new(vec!["127.0.0.1".into()])?;
    params.not_before = (SystemTime::now() - DAY).into();
    params.not_after = (SystemTime::now() + DAY).into();
    // The only kind of key a browser takes by hash.
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)?;
    let certificate = Certificate::from_der(params.self_signed(&key)?.der().to_vec())?;
    let hash: [u8; 32] = *certificate.hash().as_ref();
    let identity =
        Identity::new(CertificateChain::single(certificate), PrivateKey::from_der_pkcs8(key.serialize_der()));

    let socket = UdpSocket::bind("127.0.0.1:0")?;
    let address = socket.local_addr()?;
    let listener = Listener::new(
        socket,
        identity,
        Policy {
            authority: address.to_string().parse()?,
            origins: vec![origin.clone()],
            max_sessions: 64,
            handshake_timeout: Duration::from_secs(5),
            // Below the 20 seconds that the test waits: a browser may close its connection without a word.
            idle_timeout: Duration::from_secs(10),
        },
    )?;
    let realtime = RealtimeOptions { transports: Some(vec![Transport::Webtransport]), ..Default::default() };
    let app = App::builder()
        .options(AppOptions { trusted_origins: vec![origin], realtime: Some(realtime), ..Default::default() })
        .channel(room())
        .build()?;
    let server = Arc::new(Server::new(Arc::new(app), Default::default()));
    server.start().await;
    println!("{}", serde_json::json!({ "port": address.port(), "hash": hash }));
    listener.run(server, std::future::pending()).await?;
    Ok(())
}
