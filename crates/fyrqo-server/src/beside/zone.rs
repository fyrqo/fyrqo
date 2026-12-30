//! The time zone of the machine, for the local dates of a program beside the server.

use std::path::Path;

/// Where systems keep what they know of the zones.
const ZONES: &str = "zoneinfo/";

/// Its name, such as `Europe/Berlin`: what `TZ` says, or the file that `/etc/localtime` is. `UTC` where there is neither.
pub(super) fn name() -> String {
    named(std::env::var("TZ").ok(), std::fs::read_link(Path::new("/etc/localtime")).ok().as_deref())
}

/// A name of UTC is `UTC`, for which nobody needs a file. "": it can't be told, and the JavaScript has to say it.
fn named(tz: Option<String>, link: Option<&Path>) -> String {
    let name = match (tz.filter(|tz| !tz.is_empty()), link) {
        (Some(tz), _) => tz.trim_start_matches(':').to_owned(),
        (None, Some(link)) => {
            link.to_string_lossy().split_once(ZONES).map(|(_, name)| name.to_owned()).unwrap_or_default()
        }
        (None, None) if Path::new("/etc/localtime").exists() => String::new(),
        (None, None) => "UTC".to_owned(),
    };
    let utc = matches!(name.trim_start_matches("Etc/"), "UTC" | "UCT" | "GMT" | "Universal" | "Zulu" | "Greenwich");
    if utc { "UTC".to_owned() } else { name }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_zone_has_the_name_that_the_system_gives_it() {
        let link = Path::new("/usr/share/zoneinfo/Asia/Kolkata");
        assert_eq!(named(None, Some(link)), "Asia/Kolkata");
        assert_eq!(named(Some(String::new()), Some(link)), "Asia/Kolkata");
        assert_eq!(named(Some(":Europe/Berlin".into()), Some(link)), "Europe/Berlin");
        assert_eq!(named(None, Some(Path::new("../usr/share/zoneinfo/Etc/UTC"))), "UTC");
        assert_eq!(named(Some("GMT".into()), None), "UTC");
        assert_eq!(named(None, Some(Path::new("/somewhere/else"))), "");
    }
}
