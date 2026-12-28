---
'fyrqo': patch
---

Deno answers more requests with less waiting. What a request carries across `await` is kept in Deno's async context itself, where Deno's own `AsyncLocalStorage` holds each request in memory until a full garbage collection. That stopped the server for some milliseconds many times a second. And an answer made of a text gets its headers and Deno's own classes only when something asks for them. A small endpoint takes about a third less processor time, a page 40% less, a checked JSON body a fifth, and the slowest 1% of the answers come two to six times sooner. The queue of a busy server asks for the signal of a request only when that has really waited: on Deno this took as long as a small answer.
