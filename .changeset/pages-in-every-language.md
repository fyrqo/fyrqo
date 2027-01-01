---
'fyrqo': minor
---

Pages with text from a database in every language (RFC 0059): `export const after = [livePages({ translator: mozilla() })]` in a page or a layout takes the sentences out of a finished page, has each translated once, keeps them in `ctx.kv`, and puts them in. The first reader gets the original at once. After an edit only the sentences that changed are translated again. Translators get sentences, never HTML. With `pages` it is the `handle` of `src/hooks.ts` instead. It works on TypeScript servers, in Workers, and beside a server in Duoryn.

`fyrqo translator` is a translation server of your own with the models Firefox uses, free and without another service: `MOZILLA_KEY=… fyrqo translator --host 0.0.0.0 --languages de,ta`. `mozilla()` finds it by `MOZILLA_URL` and `MOZILLA_KEY`, also from the variables of a Worker. `libreTranslate()` asks a LibreTranslate server, and any other service is a function. The guide is at [Text written after the build](https://www.fyrqo.com/docs/i18n#text-written-after-the-build).

Changes (Languages): the second argument of a `TranslationProvider` has one more field, `platform`: the host's bindings when a page is translated, `undefined` in `fyrqo i18n translate`.
