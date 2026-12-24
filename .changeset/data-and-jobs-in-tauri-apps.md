---
"fyrqo": patch
---

Desktop and mobile apps with the Rust runtime have a place for their data, and run their schedules.

Changes (Apps): while a Tauri app with the Rust runtime is open, its `cron` schedules, delayed jobs and retries run at their time. Schedules never ran, and the others waited until the next job was sent.

Changes (Apps): `fyrqo tauri init` writes an app that keeps its databases, files and the key of `ctx.session` in the user's own folder for it, and that runs `onStop` when it closes. A relative path (`data/app.db`) started wherever the app was opened from, and a page that read `ctx.session` was a 500, because a user's computer has no `SESSION_SECRET`. The guide says [what of a session lasts in an app](/docs/apps#data-sessions-and-jobs).

**What to do:** in a project that you have made before, change three places of `src-tauri/src/lib.rs`, as [the guide shows](/docs/apps#data-sessions-and-jobs).
