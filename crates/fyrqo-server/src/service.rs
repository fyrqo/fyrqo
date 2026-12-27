//! A `tower::Service`, to mount a Fyrqo app inside axum or any tower stack.

use crate::server::{Fetch, ServerPlatform};
use crate::visitor::{Gone, only_reads, to_its_end};
use futures_util::StreamExt;
use fyrqo::{Body, Request, Response};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::task::{Context, Poll};

#[derive(Clone)]
pub struct FetchService {
    app: Arc<dyn Fetch>,
    env: Arc<HashMap<String, String>>,
    tasks: tokio_util::task::TaskTracker,
    outbound: Arc<crate::outbound::Client>,
}

impl FetchService {
    pub fn new(app: Arc<dyn Fetch>) -> FetchService {
        FetchService {
            app,
            env: Arc::default(),
            tasks: tokio_util::task::TaskTracker::new(),
            outbound: Arc::new(crate::outbound::Client::new(None)),
        }
    }

    fn run(&self, mut request: Request) -> fyrqo::BoxFuture<'static, Response> {
        let gone = request.extensions_mut().remove::<Gone>().map(|visitor| visitor.0);
        let platform = ServerPlatform::background(self.env.clone(), self.tasks.clone(), self.outbound.clone());
        self.app.fetch(request, Arc::new(ServerPlatform { gone, ..platform }))
    }
}

impl<B> tower_service::Service<http::Request<B>> for FetchService
where
    B: http_body::Body<Data = bytes::Bytes> + Send + 'static,
    B::Error: std::error::Error + Send + Sync + 'static,
{
    type Response = Response;
    type Error = Infallible;
    type Future = fyrqo::BoxFuture<'static, Result<Response, Infallible>>;

    fn poll_ready(&mut self, _cx: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, req: http::Request<B>) -> Self::Future {
        let (parts, body) = req.into_parts();
        let stream = http_body_util::BodyStream::new(body).filter_map(|f| async move {
            match f {
                Ok(f) => f.into_data().ok().map(Ok),
                Err(e) => Some(Err(Box::new(e) as fyrqo::body::BoxError)),
            }
        });
        let request = http::Request::from_parts(parts, Body::stream(stream));
        let service = self.clone();
        Box::pin(async move {
            if only_reads(&request) {
                return Ok(service.run(request).await);
            }
            Ok(to_its_end(&service.tasks, request, |request| service.run(request)).await)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::FetchService;
    use fyrqo::{App, Body, Ctx, Method};
    use std::sync::Arc;
    use tower_service::Service;

    /// No server has read the request before: a client may send each cookie on a line of its own (RFC 9113 §8.2.3).
    #[tokio::test]
    async fn an_app_in_another_server_reads_every_line_of_a_header() {
        let both = |ctx: Arc<Ctx>| async move {
            let cookie = |name: &str| ctx.cookie(name).unwrap_or_default();
            Ok(fyrqo::text(&format!("{} {} {}", cookie("a"), cookie("b"), ctx.header("x-list").unwrap_or("")), 200))
        };
        let app = App::builder().api(Method::GET, "/a", both).build().unwrap();
        let request = http::Request::get("http://site.test/a").header("cookie", "a=1").header("cookie", "b=2");
        let request = request
            .header("x-list", "one")
            .header("x-list", "two")
            .body(http_body_util::Empty::<bytes::Bytes>::new())
            .unwrap();
        let answer = FetchService::new(Arc::new(app)).call(request);
        let Ok(answer) = answer.await;
        let Body::Full(text) = answer.into_body() else { panic!("a whole answer") };
        assert_eq!(text, "1 2 one, two");
    }
}
