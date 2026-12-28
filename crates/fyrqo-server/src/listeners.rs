//! The sockets a server listens on (RFC 0031 §4): TCP on each `server.listen` address (IPv4, IPv6, with `IPV6_V6ONLY`
//! when an IPv4 address shares the port), Unix sockets, and the admin listener. An address that can't open stops
//! the start, named.

use crate::listen::Address;
use std::io::{Error, ErrorKind, IoSlice, Result};
use std::net::SocketAddr;
use std::pin::Pin;
use std::task::{Context, Poll, ready};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

/// A connection's byte stream: TCP or a Unix socket.
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + 'static {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + 'static> Io for T {}

/// A connection that ends when its client takes nothing for `limit` of what is written to it.
pub(crate) struct Taken<S> {
    stream: S,
    limit: Duration,
    /// Since the client last took something, while a write waits for it.
    waiting: Option<Pin<Box<tokio::time::Sleep>>>,
}

impl<S> Taken<S> {
    pub(crate) fn new(stream: S, limit: Duration) -> Self {
        Taken { stream, limit, waiting: None }
    }

    fn within<T>(&mut self, cx: &mut Context<'_>, written: Poll<Result<T>>) -> Poll<Result<T>> {
        if written.is_ready() {
            self.waiting = None;
            return written;
        }
        let limit = self.limit;
        ready!(self.waiting.get_or_insert_with(|| Box::pin(tokio::time::sleep(limit))).as_mut().poll(cx));
        Poll::Ready(Err(Error::new(ErrorKind::TimedOut, "the client takes nothing of what is sent")))
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Taken<S> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Taken<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write(cx, buf);
        self.within(cx, written)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[IoSlice<'_>],
    ) -> Poll<Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write_vectored(cx, bufs);
        self.within(cx, written)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

/// One open listener.
pub enum Bound {
    Tcp(tokio::net::TcpListener),
    /// With its path, and which file it made there.
    #[cfg(unix)]
    Unix(tokio::net::UnixListener, String, Option<FileId>),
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
            Bound::Unix(l, ..) => {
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
            Bound::Unix(_, path, _) => Address::Unix(path.clone()).to_string(),
        }
    }

    /// Closes it. A Unix socket's file goes first, while no other server can take the path, and only if it is the one
    /// made here.
    pub fn close(self) {
        #[cfg(unix)]
        if let Bound::Unix(_, path, made @ Some(_)) = &self
            && socket_file(path) == *made
        {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// A file's device and number on it.
#[cfg(unix)]
type FileId = (u64, u64);

/// Which Unix socket is at `path`, if one is.
#[cfg(unix)]
fn socket_file(path: &str) -> Option<FileId> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    let file = std::fs::symlink_metadata(path).ok()?;
    file.file_type().is_socket().then(|| (file.dev(), file.ino()))
}

/// Removes a Unix socket left by a server that did not stop cleanly. Anything else at the path stays, also the socket
/// of a server that still answers, and binding there then fails, naming it.
#[cfg(unix)]
async fn clear_socket_file(path: &str) {
    if socket_file(path).is_some()
        && let Err(e) = tokio::net::UnixStream::connect(path).await
        && e.kind() == std::io::ErrorKind::ConnectionRefused
    {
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
    socket.listen(WAITING)?;
    tokio::net::TcpListener::from_std(socket.into())
}

/// New connections that may wait until the server takes them. The system has a limit of its own (`net.core.somaxconn` on
/// Linux) and takes the smaller of the two.
const WAITING: i32 = i32::MAX;

/// A listener on a Unix socket. With tokio's `bind` 128 connections wait, and one more fails at once.
#[cfg(unix)]
fn unix(path: &str) -> std::io::Result<tokio::net::UnixListener> {
    use socket2::{Domain, SockAddr, Socket, Type};
    let socket = Socket::new(Domain::UNIX, Type::STREAM, None)?;
    socket.set_nonblocking(true)?;
    socket.bind(&SockAddr::unix(path)?)?;
    socket.listen(WAITING)?;
    tokio::net::UnixListener::from_std(socket.into())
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
            clear_socket_file(path).await;
            let listener = unix(path).map_err(named)?;
            Ok(Bound::Unix(listener, path.clone(), socket_file(path)))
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

#[cfg(all(test, target_os = "linux"))]
#[tokio::test]
async fn many_new_connections_wait_for_a_server_that_takes_none_yet() {
    let path = std::env::temp_dir().join(format!("fyrqo-waiting-{}.sock", std::process::id()));
    let address = Address::Unix(path.to_string_lossy().into());
    let opened = bind(&address).await.unwrap();
    let allowed: usize = std::fs::read_to_string("/proc/sys/net/core/somaxconn").unwrap().trim().parse().unwrap();
    let mut open = Vec::new();
    for _ in 0..allowed.min(600) {
        open.push(tokio::net::UnixStream::connect(&path).await.unwrap());
    }
    drop((open, opened));
    let _ = std::fs::remove_file(&path);
}
