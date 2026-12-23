---
"fyrqo": minor
---

Changes (Build): an app that uses a package with a native part, such as `sharp`, or a package that reads files next to its own code now starts from its build output alone. A bundle cannot hold such a package, so `fyrqo build` copies it with all it needs into `node_modules` next to the server (`dist/node_modules`, `dist/node/node_modules`, …) and names it at the end. An app without such a package gets the same output as before.

**What to do when the build names a package:**

- Deploy the whole output folder, `node_modules` included. The Dockerfiles in the guide already do. A copy step of your own for that package is no longer needed.
- Build on the kind of machine the server runs on: a native part is made for one system, one processor and one C library.
- On Deno, add `--allow-ffi` for a native part.

The build also lists packages whose files it cannot copy, because their code is compiled with the app (linked from another folder, or with JSX or CSS). Those files must be installed where the server runs. The guide shows the lines for a Dockerfile, also for packages that are only named in a string.

`loadApp` in tests loads these packages from where they are installed. An adapter of your own gets the copies through `bundle()`. A `.node` or `.wasm` file that your own code imports now goes along with the server too, wherever an adapter puts it. In `fyrqo dev`, an installed package that calls `require` with a name it puts together is loaded once and kept across edits, as other packages are.
