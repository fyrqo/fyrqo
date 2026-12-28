---
'fyrqo': minor
---

One app can be built in several forms: `forms: { web: {}, desktop: { adapter: tauri() }, extension: { adapter: extension({ … }) } }`, in a named app or at the root of the config. Each form has the app's options with its own over them, and is a named app called `<app>-<form>`: `fyrqo build store` builds all of them, `fyrqo build store-desktop` one. They share the source, the translations and the types. `import.meta.env.FORM` tells a component its form, and what is written for another one is not in the bundle. See [One app in several forms](https://www.fyrqo.com/docs/services#one-app-in-several-forms).
