---
"fyrqo": patch
---

Changes (Build): `fyrqo build` makes its output in a folder beside `dist` and puts it in its place when the whole build, with the adapter, has succeeded. A build that fails or is stopped leaves the last good one, and says so. Before, every build deleted `dist` as it began: a running server lost its scripts and styles at once, and a failed build left nothing to start. `dist` can now be a mounted volume, or a link to the folder you serve. The build needs disk space for both versions while it runs.

Changes (Build): the first build after an app got `services` removes the files of the earlier build from `dist`, once each service has a build of its own in `dist/<name>/`. Before, `dist/index.js` or `dist/node` stayed there, and a server that was still started from it showed the old version after every deploy. `fyrqo add service` now says where the app is built from then on.

**What to do:** start each service from its own folder, such as `dist/main/`, or with `fyrqo start main`.

Changes (Hosts): in an adapter of your own, `ctx.outDir` and the other paths of the build are in that folder beside `dist`. What you log and the message of an error name the files in `dist`, but a path that you write into a file does not.

**What to do:** pass such a path through `ctx.finalPath(…)`. An adapter that writes no path of the build needs no change.
