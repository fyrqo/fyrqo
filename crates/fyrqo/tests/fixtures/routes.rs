// Written by fyrqo from src/routes. Do not edit.
/// The app's routes (`src/routes`): one type per route id.
#[allow(dead_code, clippy::all)]
pub mod routes {
    /// `/[[lang]]/pricing`.
    pub struct LangPricing;
    impl ::fyrqo::router::Route for LangPricing {
        const ID: &'static str = "/[[lang]]/pricing";
        type Params = LangPricingParams;
    }
    impl LangPricing {
        /// `/[[lang]]/pricing` with its params filled in.
        pub fn href(lang: Option<&str>) -> String {
            ::fyrqo::router::route_path("/[[lang]]/pricing", &[("lang", lang)])
        }
    }
    /// The params of `/[[lang]]/pricing`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct LangPricingParams {
        pub lang: Option<String>,
    }

    /// `/about`.
    pub struct About;
    impl ::fyrqo::router::Route for About {
        const ID: &'static str = "/about";
        type Params = AboutParams;
    }
    impl About {
        /// `/about` with its params filled in.
        pub fn href() -> String {
            ::fyrqo::router::route_path("/about", &[])
        }
    }
    /// The params of `/about`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct AboutParams {}

    /// `/api/items`.
    pub struct ApiItems;
    impl ::fyrqo::router::Route for ApiItems {
        const ID: &'static str = "/api/items";
        type Params = ApiItemsParams;
    }
    impl ApiItems {
        /// `/api/items` with its params filled in.
        pub fn href() -> String {
            ::fyrqo::router::route_path("/api/items", &[])
        }
    }
    /// The params of `/api/items`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct ApiItemsParams {}

    /// `/api/users/[id]`.
    pub struct ApiUsersId;
    impl ::fyrqo::router::Route for ApiUsersId {
        const ID: &'static str = "/api/users/[id]";
        type Params = ApiUsersIdParams;
    }
    impl ApiUsersId {
        /// `/api/users/[id]` with its params filled in.
        pub fn href(id: &str) -> String {
            ::fyrqo::router::route_path("/api/users/[id]", &[("id", Some(id))])
        }
    }
    /// The params of `/api/users/[id]`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct ApiUsersIdParams {
        pub id: String,
    }

    /// `/blog/[slug]`.
    pub struct BlogSlug;
    impl ::fyrqo::router::Route for BlogSlug {
        const ID: &'static str = "/blog/[slug]";
        type Params = BlogSlugParams;
    }
    impl BlogSlug {
        /// `/blog/[slug]` with its params filled in.
        pub fn href(slug: &str) -> String {
            ::fyrqo::router::route_path("/blog/[slug]", &[("slug", Some(slug))])
        }
    }
    /// The params of `/blog/[slug]`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct BlogSlugParams {
        pub slug: String,
    }

    /// `/docs/[...path]`.
    pub struct DocsPath;
    impl ::fyrqo::router::Route for DocsPath {
        const ID: &'static str = "/docs/[...path]";
        type Params = DocsPathParams;
    }
    impl DocsPath {
        /// `/docs/[...path]` with its params filled in.
        pub fn href(path: &str) -> String {
            ::fyrqo::router::route_path("/docs/[...path]", &[("path", Some(path))])
        }
    }
    /// The params of `/docs/[...path]`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct DocsPathParams {
        pub path: String,
    }

    /// `/files/[name].txt`.
    pub struct FilesNameTxt;
    impl ::fyrqo::router::Route for FilesNameTxt {
        const ID: &'static str = "/files/[name].txt";
        type Params = FilesNameTxtParams;
    }
    impl FilesNameTxt {
        /// `/files/[name].txt` with its params filled in.
        pub fn href() -> String {
            ::fyrqo::router::route_path("/files/[name].txt", &[])
        }
    }
    /// The params of `/files/[name].txt`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct FilesNameTxtParams {}
}
