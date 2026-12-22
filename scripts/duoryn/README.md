# Private Duoryn trial

Run `bun scripts/duoryn/search.ts` from the framework checkout with workspace dependencies installed. Use Duoryn 0.4.1-rc.1 or a compatible compiler with support for omitting the response media type. Set `DUORYN` to the compiler executable and `DUORYN_PACKAGES` to the first-party package repository when testing a separate candidate checkout.

The trial loads the search service in examples/services, scans the configured routes, builds a TypeScript reference and translates a constrained GET handler, literal before-hook locals and after-hook headers into Duoryn. The stamp plugin has one explicit implementation. Its options still come from the existing reference configuration. The trial reuses the generated OpenAPI body and tests route exclusion. The second executable lowers the framework compiler’s synchronous SSR fragments and escaped text holes for a small TSX component.

Bun performs the build and comparisons. Both native programs serve HTTP in Duoryn with an empty tool path. Builds and locks live in a temporary directory, which the trial removes on completion. It compares status, selected headers and body on ten GET requests plus 384 generated encoded queries and 18 other method checks. It verifies five HTML bodies and checks HEAD, POST and an unknown path on the page trial. Unsupported imports, shadowed helpers and unrecognized bindings fail with a source location.

The TypeScript handler omits Content-Type for 405 responses. The native lowerer emits an empty media type to preserve that behavior. The trial checks matching headers, including absent values, and the response body. The page test also checks that POST returns 405 with Allow set to GET and no Content-Type.

The public runtime selector remains unchanged. The trial covers a narrow subset of portable TypeScript. Full route semantics, methods, errors, plugin contracts, streaming, SSR layouts and hydration, storage, sessions and deployment still need parity tests before RFC 0030 runtime selection can be enabled. There is no automatic JavaScript fallback.

## Keep the tested native programs

Pass a new directory after `--out-dir` to keep the two programs, generated Duoryn, webtext source, dependency snapshots and a manifest of SHA-256 digests. Existing directories are refused. The export runs only after the comparisons succeed. Each binary accepts a loopback port. Port 0 prints a port selected by the OS. Send SIGTERM to drain the four workers.

```sh
bun scripts/duoryn/search.ts --out-dir ./duoryn-trial
./duoryn-trial/search/app 8808
# In another shell
curl 'http://127.0.0.1:8808/search?q=hello'
./duoryn-trial/page/app 8809
# In another shell
curl 'http://127.0.0.1:8809/?q=%3Chello%3E'
```

Use these as local test fixtures only. Their digests identify the build. They confer no publisher trust. The page trial renders a single component. It does not load a project page tree.
