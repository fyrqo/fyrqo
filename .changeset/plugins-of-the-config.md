---
"fyrqo": patch
---

The built server runs exactly the plugins and options that `fyrqo.config.ts` gives. The build takes the list with everything that decides about it: the spread that comes last, constants, and whatever may change the options, such as `options.strict = true` or `rules.deny('/admin')`. It follows your app's functions for this. Packages are not read. A call that gives a package's function something the list uses runs on the server too, and so does `import 'reflect-metadata'`.

Changes (Build): a build may stop, with the line and what to write. This happens when the source does not show which list of plugins counts: a function around the config (`withLogin(defineConfig({ … }))`), an object of another file spread after `plugins`, a condition around `plugins`, or `config.plugins.push(…)`. Before, such a server could run other options than the config gave, or a build failed without saying where. A config file without `export default` is an error too. None of its options counted.

**What to do:** write the final list in the object that is exported, after any spread.

Changes (Servers): a server starts only with the plugins it was built with. The list runs again when the server starts, with the server's environment. If it gives other plugins there, the start stops and names them.

**What to do:** set the variables that the list reads for the server too. `process.env.NODE_ENV` in the list keeps the value it had in the build.

Changes (Servers): checks in the config run on the server too, when they are about something that the list of plugins uses: `if (!secret) throw new Error('Set SECRET')`.
