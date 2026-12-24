//! Which addresses `fetchPublic` may reach (RFC 0045 §9): the cases that the TypeScript server's test reads too
//! (`packages/fyrqo/test/server/public-address.test.ts`).

use fyrqo::fetch::{is_public, may_be_public};

#[test]
fn an_address_is_public_or_refused_as_on_the_typescript_server() {
    let mut seen = 0;
    for line in include_str!("fixtures/addresses.txt").lines() {
        let Some((verdict, what)) = line.split_once(' ').filter(|(v, _)| *v != "#") else { continue };
        let public = if what.contains("//") {
            may_be_public(&url::Url::parse(what).unwrap())
        } else {
            is_public(what.parse().unwrap())
        };
        assert_eq!(public, verdict == "public", "{line}");
        seen += 1;
    }
    assert!(seen > 100, "{seen} cases");
}
