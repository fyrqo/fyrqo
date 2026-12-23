---
"fyrqo": patch
---

The schedules of a jobs folder that several named apps share run in one app.

Changes (Apps): named apps with one source folder each ran every schedule in `src/jobs`, so a nightly job ran once in each app. The schedules now run in the first app of the config. Apps without a server of their own and those with `server.jobs: 'off'` are passed over. `fyrqo build`, `fyrqo dev` and `fyrqo start` say which app it is. A job that an app sends runs there as before, and apps with one database for their jobs still share the work.

**What to do:** if the schedules belong to another app, for example because only that one has their database, or because you start the first app with `--jobs off`, set `server: { jobs: 'on' }` in the entry of the other one in `services`. If each app should run them, set it in each.
