---
"fyrqo": patch
---

Jobs on Cloudflare Queues keep a delay longer than 12 hours, and their `concurrency`.

Changes (Hosts): with `jobs.driver: 'cloudflare-queues'`, a job sent with a `delay` of more than 12 hours runs when the delay is over. It ran after 12 hours, because Cloudflare holds a message no longer. The same is true of a retry with a longer wait.

Changes (Hosts): with `jobs.driver: 'cloudflare-queues'`, one call of the consumer runs at most `concurrency` runs of a job at once. All jobs of a batch ran at the same time. When many jobs wait, Cloudflare makes several calls at once.

**What to do:** for a job that must run alone, set `max_concurrency` to 1 for the consumer in your Wrangler config.

Changes (Hosts): with `jobs.driver: 'cloudflare-queues'`, a job that fails for good while the database does not answer comes again, and becomes a dead letter then. On the Rust runtime it was lost, and on the TypeScript runtime the other jobs of its batch ran a second time. For that, the consumer that Fyrqo writes has `max_retries: 100`: Fyrqo counts the attempts of a job itself, and Cloudflare drops a message that has no retries left.

**What to do:** if your own Wrangler config has the consumer of the jobs, set its `max_retries` to 100.
