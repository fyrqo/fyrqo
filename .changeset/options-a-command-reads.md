---
"fyrqo": patch
---

Changes (Build): `fyrqo build --include <paths>` and `--exclude <paths>` choose the routes of the build. Until now a build ignored both: `fyrqo build --exclude /admin` listed `/admin`, and the built server answered it.

**What to do:** if your build command has one of the two, check that the build should hold only those routes. The ones it leaves out answer 404 now.

Changes (Build): a command stops at an option it does not read, and names the nearest one it does: `fyrqo build --exlude=/admin` says `did you mean --exclude?`. It also stops at an option without a value, such as `--exclude "$NOT_SET"`. Both were ignored, so a route that was to be left out was served. `--include` or `--exclude` given twice adds up, `fyrqo routes --service <name>` works as for the other commands, and `fyrqo jobs` reads options that are written with a `=`, such as `--limit=5`.

**What to do:** remove the options that a command names. `fyrqo --help` lists those it reads.
