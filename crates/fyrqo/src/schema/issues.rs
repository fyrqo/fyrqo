//! Where a value is, and what is wrong with it.
use super::Issue;
use std::fmt;

/// Where a value is: written as a JSON Pointer only for an issue, since most values have none.
#[derive(Clone, Copy)]
pub enum Path<'a> {
    Root(&'a str),
    Key(&'a Path<'a>, &'a str),
    Item(&'a Path<'a>, usize),
}

impl fmt::Display for Path<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Path::Root(at) => f.write_str(at),
            Path::Key(above, key) => write!(f, "{above}/{key}"),
            Path::Item(above, i) => write!(f, "{above}/{i}"),
        }
    }
}

/// Where issues go: the list of the answer, or a probe. The check stops once it is full.
pub enum Issues {
    List(Vec<Issue>),
    /// A branch of a union, or `not`: its first issue settles it, so one fills it.
    Probe(Option<Miss>),
}

/// Why a value does not fit a branch.
#[derive(Clone, Copy, PartialEq)]
pub enum Miss {
    /// It breaks a rule.
    Wrong,
    /// It goes on deeper than a check looks, so whether it fits is not known.
    Deep,
}

/// Too many lists and objects inside each other to look further.
pub(super) const TOO_DEEP: &str = "Schema depth exceeded";

impl Issues {
    pub fn probe() -> Self {
        Self::Probe(None)
    }
    pub fn full(&self) -> bool {
        match self {
            Self::List(all) => super::full(all),
            Self::Probe(miss) => miss.is_some(),
        }
    }
    pub fn len(&self) -> usize {
        match self {
            Self::List(all) => all.len(),
            Self::Probe(miss) => usize::from(miss.is_some()),
        }
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// Adds an issue. The text is only made for a list.
    pub fn add(&mut self, path: &Path, message: impl FnOnce() -> String) {
        match self {
            Self::List(all) => super::issue(all, &path.to_string(), message()),
            Self::Probe(miss) => *miss = miss.or(Some(Miss::Wrong)),
        }
    }
    pub(super) fn deep(&mut self, path: &Path) {
        match self {
            Self::List(all) => super::issue(all, &path.to_string(), TOO_DEEP),
            Self::Probe(miss) => *miss = miss.or(Some(Miss::Deep)),
        }
    }
    pub(super) fn into_list(self) -> Vec<Issue> {
        match self {
            Self::List(all) => all,
            Self::Probe(_) => Vec::new(),
        }
    }
}
