/**
 * End-to-end: a server in Duoryn in front of the app's Rust server, which an app with Rust of its own has, and Bun beside
 * that one for what stays JavaScript (`fixtures/duoryn-suite.ts`).
 */
import { join } from 'node:path'
import { CRATE_VERSION, cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { duorynSuite } from './fixtures/duoryn-suite.ts'

duorynSuite(
  {
    here: Bun.which(cargoBin()) !== null,
    alone: 'rust',
    files: {
      'server/Cargo.toml': `[package]
name = "shop-server"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }

[workspace]
`,
      'server/src/lib.rs': `use fyrqo::Ctx;

/// More exact than \`/api/users/[id]\`, which Duoryn has. It says what comes of the request.
#[fyrqo::api(GET, "/api/users/rust")]
pub fn seen(ctx: &Ctx) -> Vec<String> {
    let said = |name: &str| ctx.header(name).unwrap_or("nothing").to_string();
    vec![said("shop-kind"), said("x-fyrqo-peer"), said("x-forwarded-for"), format!("{:?}", ctx.platform.client_address())]
}

#[fyrqo::export]
pub fn twice(n: f64) -> f64 { n * 2.0 }
`,
      'src/routes/api/twice/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { twice } from 'rust:shop_server'
export const GET: EndpointHandler = async () => json(await twice(21))
`,
    },
    pages: ['/'],
    stays: {},
    config: '  rust: { release: false },\n',
    // The Rust server answers it.
    lost: 500,
    cases: [
      ['/api/users/rust'],
      ['/api/users/rust', { headers: { 'shop-kind': 'tea', 'x-forwarded-for': '8.8.8.8' } }],
      ['/api/twice'],
    ],
    start: (build) => [join(build, 'server', 'app')],
    program: 'fyrqo-front',
  },
  "a server in Duoryn in front of the app's Rust server",
)
