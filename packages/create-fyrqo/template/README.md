# Fyrqo app

```sh
bun run dev      # http://localhost:3977 with live reload
bun run build    # production build into dist/
bun run preview  # serve the build
```

- Pages live in `src/routes` (`+page.tsx`, `+layout.tsx`, `+server.ts`, `+404.tsx`).
- Components that use `signal()` or event handlers become islands automatically. Everything else ships as HTML only.

Run `bunx fyrqo check` to list islands and setup issues. Use `bunx fyrqo generate page /account`
to add a route. See [the guide](https://www.fyrqo.com/docs/quick-start) and
[local assistant tools](https://www.fyrqo.com/docs/ai).
