---
'fyrqo': minor
---

Two ISR values become options: `app.isr.store.prefix` (the key prefix of cached pages in Workers KV, default `isr:`, in both runtimes) and `app.isr.maxHosts` (how many hosts `revalidatePath` remembers for a custom cache store without `keys()`, default 256). In the Rust Worker crate, `WorkersKvCache` is built with `WorkersKvCache::new(kv, prefix)`.
