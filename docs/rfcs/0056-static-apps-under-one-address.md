# RFC 0056: Static apps under one address

- Start date: 2026-12-31
- Author(s): axxra
- Status: implemented (2027-01-01; accepted on 2026-12-31)

## Summary

`services: { admin: { into: 'web' } }` puts the static build of one named app into the build of another. The host gets one
folder, and each app keeps its own headers and its own 404 page.

## Motivation

A named app with `routes: { include: ['/admin'] }` is a build of its own, with its own security policy and styles. A server
or a load balancer sends `/admin` to it. A static host serves one folder, so somebody has to put the two builds together.
Copying the files is the easy part. Header rules are the hard one: Cloudflare Pages and Netlify join the values of all
rules that match, so `/admin` would have both policies, and a browser enforces both.

## Design

**When.** After the apps are built, `fyrqo build` takes the finished folders. It first takes out what it had put there
before, so each app can be built alone, and the result is the same.

**Files.** The pages of the app need a folder of their own (`/admin`), which the build finds from the pages. Its
`404.html` moves there. Other files keep their place, as pages name them by their address. A file that the site has with
other content stops the build. `robots.txt` stays the site's, and the two sitemaps become one.

**Headers.** A rule of the app for all addresses counts for its folder. What the site says of the folder and the app does
not is taken away (`! Name`), and so is a value that the app sets itself. Rules for other addresses are left out. The rules
of `public/_headers` and `public/_redirects` are treated in the same way.

**Preview.** `fyrqo preview web` has the joined rules, and answers with the 404 page of the nearest folder.

**Checks.** Both apps have the static adapter. `into` names an app of the project that goes into no other itself.

## Drawbacks

- A link from one app to the other loads the page anew. They are two apps, with a router each.
- Netlify and GitHub Pages have one 404 page for the whole site.

## Alternatives

- **One app with route groups.** It has one policy and one set of styles, which is what the second app is there to avoid.
- **A path for each file of the build** (`/admin/_fyrqo/`). `assetsPrefix` does that already. The files have their hash in
  the name, so they can share a folder.
- **A script of the project.** It has to know the rules of the hosts, and it breaks when the build changes.
