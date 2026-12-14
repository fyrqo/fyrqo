---
'fyrqo': minor
---

Supply chain (RFC 0018 §7). `fyrqo build --sbom`, or `sbom: true`, writes the app's SBOM to `dist/sbom.cdx.json`
(CycloneDX 1.7): its npm packages as installed, with licenses and lockfile hashes, the packages bundled into the
browser build (Fyrqo's runtime among them) marked `fyrqo:bundle: client`, and with the Rust runtime the server binary
and the crates it is built from. Fyrqo's own releases now carry SBOMs for the npm packages and the crates, build
provenance attestations for the tarballs, `.crate` files and SBOMs (`gh attestation verify`), and CI builds the
tarballs and crates twice to check they are reproducible. See
[Supply chain](https://www.fyrqo.com/docs/security#supply-chain).
