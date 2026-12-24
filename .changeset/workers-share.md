---
"fyrqo": patch
---

Changes (Servers): with several workers (`server.workers`, one per core by default on a TypeScript server), `revalidatePath()` and `revalidateTag()` now drop the copies of every worker before they return. Until now only the worker that ran the call dropped its copy, and the others went on serving the old page for as long as `revalidate` said, so visitors saw the old and the new page in turn. The start no longer warns about the response cache. Other machines, and processes that something else than Fyrqo starts, are still not told: the guide says how to reach them.

Changes (State): the workers of one TypeScript server share every store with `scope: 'app'`, with nothing to set up. A feature flag that was switched in one worker stayed as it was in the others until the server restarted. Now each change reaches all of them within milliseconds, also a worker that starts later; of two changes to one field, the later one stays. A function, a connection, an instance of a class or a change larger than 64 KB stays in its worker, and the server says so once.

**What to do:** set `sync: false` on an `app` store that each worker has to keep for itself: its own statistics, a count, a lock, what it is working on. Otherwise the last worker that changes a field overwrites what the others hold there. For a total of all workers, count in your database.
