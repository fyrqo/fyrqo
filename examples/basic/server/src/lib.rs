//! Rust functions the TS app calls with `import { … } from 'rust:basic_server'`.
//! In dev and on the TS runtime they run through a Node-API addon; the Rust build links them.

pub mod text;
