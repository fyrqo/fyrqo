---
"fyrqo": patch
---

Changes (Apps): `fyrqo dev` with several services gives each one its own files, also when they share their sources:

- A service whose routes already begin with its name, such as `admin: { routes: { include: ['/admin'] } }`, is at `/admin`, as in production. Before, only `/admin/admin` led to it.
- Islands, pictures and live updates work in every service. Before, those of all but the first one got a 404.
- Services that keep their translations in one folder no longer start each other's build again without end. Each adds its texts to the shared files and leaves those of the others alone.
