# Fyrqo app

```sh
bun run dev      # http://localhost:3977 with live reload
bun run build    # production build into dist/
bun run preview  # serve the build
```

- Pages live in `src/routes` (`+page.tsx`, `+layout.tsx`, `+server.ts`, `+404.tsx`).
- Components that use `signal()` or event handlers become islands automatically. Everything else ships as HTML only.

Docs: https://www.fyrqo.com
