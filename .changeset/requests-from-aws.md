---
"fyrqo": patch
---

The AWS Lambda function reads the requests of every AWS service that sends some, and knows the visitor behind CloudFront.

Changes (Hosts): on AWS Lambda, a REST API, an HTTP API with payload format 1.0 and a load balancer get the page they asked for. The function did not find the path in their events and answered every one, also `POST /login`, with the home page and a `200`. An event without a path is no request: the function answers nothing and logs it. A request whose `Host` is no host name gets a `400`, as from the other servers.

Changes (Hosts): `server.trustProxy` works on AWS Lambda. Behind CloudFront, `ctx.platform.clientAddress` was the address of a CloudFront server, so all visitors who came through it shared one rate limit.

**What to do:** set `server.trustProxy: 1` if CloudFront is in front of the function. The [guide](/docs/deployment#aws-lambda) has the whole setup.
