---
'fyrqo': patch
---

Prevent concurrent retries inside one handler from both executing. Match the host, query, representation and declared credentials before replay. Event streams stay live and a 205 stays empty. A retry against an older stored fingerprint can return 422 until the record expires. Confirm the operation before using another key. Cursor pages now support the ETag plugin consistently on both runtimes.
