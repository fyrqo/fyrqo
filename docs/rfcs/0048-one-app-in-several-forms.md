# RFC 0048: One app in several forms

- Start date: 2026-12-28
- Author(s): axxra
- Status: accepted by the founder on 2026-12-28, see the [tracker](tracker.json)

## Summary

`forms` lists what an app is built as: a site, a desktop and phone app, a browser extension. Each form has the options of
the app with its own over them. `fyrqo build store` builds all of them, from one source.

```ts
services: {
  store: {
    srcDir: 'src/store',
    forms: {
      web: {},
      desktop: { adapter: tauri() },
      extension: { adapter: extension({ pages: { popup: '/popup' } }), routes: { include: ['/popup'] } },
    },
  },
}
```

## Motivation

The founder asked whether one app can be a site, a mobile app, a desktop app and an extension. Three named apps with the
same `srcDir` could do it, but the project had to repeat the source and the options in each, had no name for all three,
kept a set of translations for each, and a component could not tell where it runs.

## Design

### 1. A form is a named app

Reading the config turns each form into a named app called `<app>-<form>`, in the place of the app that lists it. From
there on nothing knows about forms: the build, `dev`, `start`, `deploy`, the checks and the types work on it as on any
named app, with an output folder (`dist/store-desktop/`), a work folder and names on a host of its own.

`forms` at the root of the config is for a project with one app. Its forms are called by their own names.

A form takes every option of a named app but `srcDir` and `entry`: one source is what makes them forms of one app. A
value of the form replaces the app's, also when one writes `port` and the other `server.port`. Plugins of the form come
after the app's, and `excludePlugins` adds to the app's.

### 2. How pages are made

There is no option for it. The adapter of a form decides, as everywhere.

### 3. Commands

A command takes a form (`fyrqo build store-desktop`) or the app for all of its forms (`fyrqo build store`).

### 4. In code

`import.meta.env.FORM` is the name of the form. The build writes it in as a constant, on the server, in the browser and in
Rust, so what is written for another form is not in the bundle. `fyrqo sync` types it as the forms of the app. In an app
without forms it is `undefined`.

A page that only one form has is a matter of `routes`, which exists.

### 5. Translations

The forms of an app share its catalogs. A build of one only adds its texts, as with services that share a catalog: it
cannot know what the others use.

## Alternatives

- **`store/desktop` as the name.** It reads well, but such a name cannot be a name in DNS, of a systemd unit or in an
  environment variable, so each of those places would need a second one.
- **An option for the render mode of a form.** It could only repeat the adapter or contradict it.
- **A source folder for each form.** That is a second named app, which exists.

## Adoption

New. A config without `forms` is read as before.
