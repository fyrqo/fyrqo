---
"fyrqo": patch
---

`ctx.files` in a folder (`driver: 'fs'`) replaces a file as a whole, on both runtimes. A reader gets the old file or the new one. A write that fails, on a full disk for example, changes nothing. Of several writes of one file at once, the last one stays, with its type.

Changes (Data): a file that `ctx.files` replaces is a new file on the disk. It has the default permissions and owner of the server, it takes the place of a symbolic link instead of following it, and the disk needs room for both versions for a moment.

**What to do:** when other programs read these files, let the server's `umask` give them access.

Files are written in `.fyrqo-meta/tmp` first, and what a crash leaves there is removed an hour later.

On the Rust runtime, `ctx.files.get` of a name that only a folder has is `null` instead of an error, and `list` follows links to folders, both as on TypeScript.

The file checks of `fyrqo/test/drivers` and `fyrqo::data::conformance` cover this, so a driver of your own may fail the new "a file is whole while others write it". Such a driver writes to a temporary name first, then renames.
