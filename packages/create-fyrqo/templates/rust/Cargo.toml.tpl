[package]
name = "{{pkg}}"
version = "0.1.0"
edition = "2024"
publish = false

[dependencies]
# Without the built-in plugins' features: `fyrqo build` turns on those the app lists.
fyrqo = { version = "{{crate}}", default-features = false }
serde = { version = "1", features = ["derive"] }

# Its own workspace: `fyrqo build` links it into the generated server crate.
[workspace]
