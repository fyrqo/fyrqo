---
"fyrqo": patch
---

Changes (Hosts): a Worker on Cloudflare no longer carries the SQLite drivers, which cannot run there: about 2 KB less after gzip. An app with `driver: 'sqlite'` on Workers is told to use `d1` or `cloudflare-kv`, where it got "Illegal constructor".
