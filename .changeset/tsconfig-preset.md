---
'fyrqo': patch
---

A `tsconfig.json` can extend a package by its name alone, as in TypeScript: `"extends": "@acme/tsconfig"` reads the package's `tsconfig.json`. Before, the build stopped with "Cannot find package".
