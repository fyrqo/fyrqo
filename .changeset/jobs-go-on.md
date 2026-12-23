---
"fyrqo": patch
---

On the Rust runtime, running jobs go on while the server looks for the next ones. Before, a job that waited for the SQLite database which also keeps the queue could stop every statement on it for good. A statement that waits for its turn no longer holds up others when its own request is not read, and at a shutdown the jobs that are cut off let go of the database before they return to the queue. A job that is sent while the server starts is one of these too: a stop waits for it, and puts it back into the queue when it takes too long.
