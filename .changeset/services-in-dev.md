---
"fyrqo": patch
---

Changes (Build): in `fyrqo dev` with several services, one whose routes already begin with its name, such as `admin: { routes: { include: ['/admin'] } }`, is at `/admin`, as in production. Before, only `/admin/admin` led to it.

Changes (Build): islands, pictures and live updates work in every service of `fyrqo dev`, also when services share their sources. Before, those of all but the first one got a 404.

Services that keep their translations in one folder no longer start each other's build again without end. Each adds its texts to the shared files and leaves those of the others alone.
