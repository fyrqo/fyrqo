---
"fyrqo": patch
---

Keep the server running when its log can't be written: the disk is full, or the program that reads the log has ended. A Node server ended then, and Deno and Rust servers failed requests. Now the line is lost, the request is answered, and the new metric `fyrqo_log_lines_lost_total` counts it.

Changes (Servers): access logs, slow request lines, audit events and job lines of the production servers go straight to standard output and standard error, no longer through `console`. The text is the same.

**What to do:** if your code replaces `console.log` to catch these lines, read the process's output instead.

Keep the work of an `audit` hook alive after the answer (`waitUntil` on serverless hosts), and wait for it at a graceful stop, as for `handleError`. The same now holds for the `handleError` of a job. When an `audit` or `securityReport` hook fails, or the URL in `security.report` answers with an error, the event or the report itself goes to standard error after the error, so look for `{"audit":…}` and `{"securityReport":…}` there. A BigInt in the details of an audit event, or as the user's id, is written as its digits. It made the request fail before.

On Cloudflare with the Rust runtime, Fyrqo's own lines (audit events, jobs, errors) now reach the Workers log. They were written nowhere.
