//! The sockets a server listens on (RFC 0031 §4): TCP on each `server.listen` address (IPv4, IPv6, with `IPV6_V6ONLY`
//! when an IPv4 address shares the port), Unix sockets, and the admin listener. An address that can't open stops
//! the start, named.

use crate::listen::Address;
use std::net::SocketAddr;
use tokio::io::{AsyncRead, AsyncWrite};

/// A connection's byte stream: TCP or a Unix socket.
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + 'static {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + 'static> Io for T {}

/// One open listener.
pub enum Bound {
    Tcp(tokio::net::TcpListener),
    #[cfg(unix)]
    Unix(tokio::net::UnixListener, String),
}

impl Bound {
    /// The next connection, and its peer's address (none for a Unix socket).
    pub async fn accept(&self) -> std::io::Result<(Box<dyn Io>, Option<SocketAddr>)> {
        match self {
            Bound::Tcp(l) => {
                let (stream, peer) = l.accept().await?;
                let _ = stream.set_nodelay(true);
                Ok((Box::new(stream), Some(peer)))
            }
            #[cfg(unix)]
            Bound::Unix(l, _) => {
                let (stream, _) = l.accept().await?;
                Ok((Box::new(stream), None))
            }
        }
    }

    /// The TCP address it took (the port the system chose for `:0`).
    pub fn local_addr(&self) -> Option<SocketAddr> {
        match self {
            Bound::Tcp(l) => l.local_addr().ok(),
            #[cfg(unix)]
            Bound::Unix(..) => None,
        }
    }

    /// As `fyrqo/serve` writes a bound address: `127.0.0.1:3000`, `[::1]:3000`, `unix:/run/app.sock`.
    pub fn text(&self) -> String {
        match self {
            Bound::Tcp(l) => l.local_addr().map_or_else(
                |_| String::new(),
                |a| Address::Tcp { host: crate::listen::ip_text(&a.ip()), port: a.port(), v6_only: false }.to_string(),
            ),
            #[cfg(unix)]
            Bound::Unix(_, path) => Address::Unix(path.clone()).to_string(),
        }
    }

    /// Closes it; a Unix socket's file goes with it.
    pub fn close(self) {
        #[cfg(unix)]
        if let Bound::Unix(l, path) = self {
            drop(l);
            clear_socket_file(&path);
        }
    }
}

/// Removes a Unix socket left by a server that did not stop cleanly; anything else at the path stays, and binding
/// there then fails, naming it.
#[cfg(unix)]
fn clear_socket_file(path: &str) {
    use std::os::unix::fs::FileTypeExt;
    if std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_socket()) {
        let _ = std::fs::remove_file(path);
    }
}

/// A TCP listener on `addr`; IPv6 only when `v6_only` (so an IPv4 listener can share the port).
fn tcp(addr: SocketAddr, v6_only: bool) -> std::io::Result<tokio::net::TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(Domain::for_address(addr), Type::STREAM, Some(Protocol::TCP))?;
    if addr.is_ipv6() {
        socket.set_only_v6(v6_only)?;
    }
    // As tokio's `bind` does on Unix: a restart can take the port while old connections wait out TIME_WAIT.
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.set_nonblocking(true)?;
    socket.bind(&addr.into())?;
    socket.listen(1024)?;
    tokio::net::TcpListener::from_std(socket.into())
}

/// Opens `address`. The error names it.
pub async fn bind(address: &Address) -> std::io::Result<Bound> {
    let named = |e: std::io::Error| std::io::Error::new(e.kind(), format!("[fyrqo] can't listen on {address}: {e}"));
    match address {
        Address::Tcp { host, port, v6_only } => {
            let mut last = None;
            for addr in tokio::net::lookup_host((host.as_str(), *port)).await.map_err(named)? {
                match tcp(addr, *v6_only) {
                    Ok(l) => return Ok(Bound::Tcp(l)),
                    Err(e) => last = Some(e),
                }
            }
            Err(named(last.unwrap_or_else(|| std::io::Error::other("no address for the host"))))
        }
        #[cfg(unix)]
        Address::Unix(path) => {
            clear_socket_file(path);
            tokio::net::UnixListener::bind(path).map(|l| Bound::Unix(l, path.clone())).map_err(named)
        }
        #[cfg(not(unix))]
        Address::Unix(_) => Err(named(std::io::Error::other("Unix sockets need a Unix host"))),
    }
}

/// The local CLI may retry a busy preview port. Keep the successful socket open throughout startup.
pub(crate) async fn bind_preview(address: &Address, attempts: u16) -> std::io::Result<Bound> {
    let Address::Tcp { host, port, v6_only } = address else { return bind(address).await };
    if host != fyrqo::defaults::PREVIEW_HOST || *port == 0 || attempts <= 1 {
        return bind(address).await;
    }
    for i in 0..attempts {
        let candidate = port.checked_add(i).unwrap_or(u16::MAX - i);
        let next = Address::Tcp { host: host.clone(), port: candidate, v6_only: *v6_only };
        match bind(&next).await {
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && i + 1 < attempts => continue,
            result => return result,
        }
    }
    unreachable!("at least one port was attempted")
}

#[cfg(test)]
#[tokio::test]
async fn preview_uses_a_different_port_only_when_allowed() {
    let busy = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = busy.local_addr().unwrap().port();
    let address = Address::Tcp { host: "127.0.0.1".into(), port, v6_only: false };
    assert!(bind_preview(&address, 1).await.is_err());
    let opened = bind_preview(&address, 20).await.unwrap();
    assert_ne!(opened.local_addr().unwrap().port(), port);
}
