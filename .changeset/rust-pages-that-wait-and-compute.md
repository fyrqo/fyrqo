---
"fyrqo": patch
---

Changes (Rust): a route that waits for data and then computes for long counts as one that computes for long. Its quick pieces of work hid the long one, so it stayed on the threads of the short requests. With 200 visitors on such a page a health check waited up to a second, and now 99 of 100 take 3 ms at the most. Such routes, and all that compute for long, may now use the whole part of the processors that `server.reserve` leaves. It was rounded down to whole processors: 3 of 3.6, and 1 of 1.8 on a machine with two.
<!-- docs: none, the guide says already that long calculations hold up nobody -->
