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
