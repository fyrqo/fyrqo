---
"fyrqo": patch
---

JavaScript beside a Rust server needs less memory for large answers. The buffer that it sends them from was made anew after each send, and kept what a busy server had already taken: with 32 requests at once for 40 KB of JSON the process had up to 289 MB. It has 56 MB now, and answers 5 to 17% more of these requests.
