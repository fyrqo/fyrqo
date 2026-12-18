# create-fyrqo

```sh
bun create fyrqo my-app                       # pages, contracts and an API
bun create fyrqo my-api --kind api --schema zod --yes
bun create fyrqo workspace --layout monorepo --yes
bun create fyrqo servers --layout services --yes
bun create fyrqo my-site --adapter static
bun create fyrqo my-app --adapter cloudflare  # Cloudflare Workers
```

Run `bun run dev` inside a new app. `--yes` selects defaults, `--dry-run` previews files,
and `--no-install --no-git` leaves dependency installation and Git setup to you.
For an existing folder, start with `bunx fyrqo init --dry-run`.

See [Quick start](https://www.fyrqo.com/docs/quick-start) for the choices and
[the CLI guide](https://www.fyrqo.com/docs/cli#create-fyrqo) for presets and templates.
