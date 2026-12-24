---
"fyrqo": patch
---

Changes (Requests): a `Location` header that your code writes itself (`new Response(null, { status: 303, headers: { location: '/café' } })`) goes out with the characters outside ASCII escaped, `/caf%C3%A9`, as `redirect()` writes it and as the Rust server does. The TypeScript servers sent the letter as a single byte that browsers do not read as `é`. An address that is ASCII already is sent as it is. For letters beyond `ÿ` use `redirect()`: JavaScript refuses to make a header with them.
