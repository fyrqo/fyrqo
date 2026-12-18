# Optional integrations

An isolated test app for the [database](../docs/guide/openapi.md#databases-and-schemas-from-another-team)
and [authentication](../docs/guide/sessions.md#provider-recipes) recipes. Each integration is independent.
The app deliberately contains several alternative implementations for the same task. Use only the pieces
you need. The SQLite fixtures, test identities and preview endpoints are for local testing.

From the repository root with Bun and Node 24 installed, run

```sh
bun install --frozen-lockfile
bun scripts/build-types.ts --check
cd recipes
bun install --frozen-lockfile --ignore-scripts
bun run check
```

The second install reads this directory's lockfile. Run `bun audit` from `recipes/` to check it separately
from the framework's dependencies. A local override pins the copy of Effect used by
`@prisma/config` to a [patched version](https://github.com/advisories/GHSA-7589-6fvf-x4pw).
Remove the override once Prisma resolves a patched version on its own. This toolchain is private to
the recipes.

The check generates a Prisma client and a typed JSON Schema, checks them against the declarations a
consumer gets, builds the example in-process and runs the provider tests. Keys are generated in memory.
The OpenID Connect transport serves signed test responses without a provider account. The proxy tests
cover the origin side of the trust boundary. Configure and test the actual gateway, authenticator
enrollment and account storage separately for your deployment.
