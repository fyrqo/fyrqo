//! Deploy-time flags and environment: `--port`, `--host`, `--include`, `--exclude`, `--workers`, `PORT`, `HOST`.

use crate::capacity::{Workers, parse_workers};
use crate::options::ServeOptions;
use fyrqo::defaults as d;

#[derive(Debug, Default, PartialEq)]
pub struct Args {
    pub port: Option<u16>,
    pub host: Option<String>,
    /// Comma-separated paths: they narrow the build's route lists (`FYRQO_ROUTES_INCLUDE`).
    pub include: Option<String>,
    /// The same for `FYRQO_ROUTES_EXCLUDE`.
    pub exclude: Option<String>,
    /// `--workers`: worker threads (read before the runtime starts, by `capacity::runtime`).
    pub workers: Option<Workers>,
    pub reserve: Option<f64>,
    /// `--jobs on|off|only`: where the app's jobs run.
    pub jobs: Option<crate::spec::JobsMode>,
}

/// Parses `--port 8080`, `--host=127.0.0.1`, `--include /api`, `--workers 4`; other arguments are ignored.
pub fn parse_args<I: IntoIterator<Item = String>>(argv: I) -> Result<Args, String> {
    let argv: Vec<String> = argv.into_iter().collect();
    let mut out = Args::default();
    let mut i = 0;
    while i < argv.len() {
        let arg = &argv[i];
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if arg.starts_with("--") => (n.to_string(), Some(v.to_string())),
            _ => (arg.clone(), None),
        };
        let mut value = || -> Result<String, String> {
            if let Some(v) = inline.clone() {
                return Ok(v);
            }
            i += 1;
            argv.get(i).cloned().ok_or_else(|| format!("[fyrqo] {name} needs a value"))
        };
        match name.as_str() {
            "--port" => out.port = Some(value()?.parse().map_err(|_| "[fyrqo] invalid --port".to_string())?),
            "--host" => out.host = Some(value()?),
            "--include" => out.include = Some(value()?),
            "--exclude" => out.exclude = Some(value()?),
            "--mode" => {
                return Err(
                    "[fyrqo] --mode is gone: --include <paths> or --exclude <paths> narrow the routes this server serves"
                        .to_string(),
                );
            }
            "--jobs" => {
                out.jobs = Some(
                    crate::jobs::parse(&value()?)
                        .ok_or_else(|| "[fyrqo] --jobs must be on, off or only".to_string())?,
                );
            }
            "--usage" => {
                let usage = value()?;
                out.reserve = match usage.as_str() {
                    "inherit" => None,
                    "full" => Some(0.0),
                    _ => Some(1.0 - utilization(&usage)?),
                };
            }
            "--workers" => {
                out.workers = Some(
                    parse_workers(&value()?)
                        .ok_or_else(|| "[fyrqo] --workers must be auto or a whole number from 1".to_string())?,
                );
            }
            _ => {}
        }
        i += 1;
    }
    Ok(out)
}

fn utilization(value: &str) -> Result<f64, String> {
    let pct = value.strip_suffix('%').unwrap_or_default();
    let decimal = pct.split('.').count() <= 2
        && pct.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
    if decimal
        && let Ok(n) = pct.parse::<f64>()
        && n > 0.0
        && n <= 100.0
    {
        return Ok(n / 100.0);
    }
    Err("[fyrqo] --usage expects inherit, full, or a percentage greater than 0 and at most 100".to_owned())
}

/// Flags beat env, env beats options, options beat defaults; `--include` / `--exclude` become env bindings.
pub fn with_deploy_args(mut options: ServeOptions, args: &Args) -> (ServeOptions, u16, String) {
    options.reserve = args.reserve.or(options.reserve);
    let (deploy_port, deploy_host) = deploy_address(args);
    let port = deploy_port.or(options.port).unwrap_or(u16::try_from(d::SERVER_PORT).unwrap_or(3000));
    let host = deploy_host.or_else(|| options.host.clone()).unwrap_or_else(|| d::SERVER_HOST.to_string());
    if let Some(v) = &args.include {
        options.env.insert(d::ENV_ROUTES_INCLUDE.to_string(), v.clone());
    }
    if let Some(v) = &args.exclude {
        options.env.insert(d::ENV_ROUTES_EXCLUDE.to_string(), v.clone());
    }
    (options, port, host)
}

/// What a server says that starts with `FYRQO_MODE` set. Who set it to keep the pages off this server gets them
/// served, so it must not go unsaid.
pub(crate) fn mode_gone(value: Option<&str>) -> Option<String> {
    value.filter(|v| !v.is_empty()).map(|_| {
        format!(
            "[fyrqo] FYRQO_MODE is gone and does nothing: {} or {} narrow the routes this server serves",
            d::ENV_ROUTES_INCLUDE,
            d::ENV_ROUTES_EXCLUDE
        )
    })
}

/// `--port` / `PORT` and `--host` / `HOST`: the address given at deploy time, when one is. It wins over
/// `server.listen` (RFC 0031 §4).
pub fn deploy_address(args: &Args) -> (Option<u16>, Option<String>) {
    let env_port = std::env::var(d::ENV_PORT).ok().and_then(|p| p.parse::<u16>().ok());
    let env_host = std::env::var(d::ENV_HOST).ok().filter(|h| !h.is_empty());
    (args.port.or(env_port), args.host.clone().or(env_host))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_string()).collect()
    }
    #[test]
    fn usage() {
        for invalid in ["-1%", "0%", "100.1%", "1e1%", "NaN%", "12"] {
            assert!(parse_args(s(&["--usage", invalid])).is_err());
        }
        let args = parse_args(s(&["--usage=12.5%"])).unwrap();
        assert_eq!(with_deploy_args(ServeOptions::default(), &args).0.reserve, Some(0.875));
        assert_eq!(parse_args(s(&["--usage", "full"])).unwrap().reserve, Some(0.0));
        assert_eq!(parse_args(s(&["--usage", "inherit"])).unwrap().reserve, None);
    }
    #[test]
    fn flags() {
        assert_eq!(
            parse_args(s(&["--port", "8080", "--host=127.0.0.1", "--include", "/api", "--exclude=/api/x", "x"]))
                .unwrap(),
            Args {
                port: Some(8080),
                host: Some("127.0.0.1".into()),
                include: Some("/api".into()),
                exclude: Some("/api/x".into()),
                workers: None,
                reserve: None,
                jobs: None
            }
        );
        assert_eq!(parse_args(s(&["--workers=auto"])).unwrap().workers, Some(Workers::Auto));
        assert!(parse_args(s(&["--workers", "0"])).unwrap_err().contains("--workers must be"));
        assert_eq!(parse_args(s(&["--port", "x"])).unwrap_err(), "[fyrqo] invalid --port");
        assert!(parse_args(s(&["--mode", "api"])).unwrap_err().contains("--mode is gone"));
        assert!(mode_gone(Some("api")).unwrap().contains("FYRQO_ROUTES_INCLUDE"));
        assert_eq!([mode_gone(None), mode_gone(Some(""))], [None, None]);
        assert_eq!(parse_args(s(&["--jobs", "only"])).unwrap().jobs, Some(crate::spec::JobsMode::Only));
        assert!(parse_args(s(&["--jobs=sometimes"])).unwrap_err().contains("--jobs must be"));
        assert_eq!(parse_args(s(&["--host"])).unwrap_err(), "[fyrqo] --host needs a value");
        let (o, port, host) = with_deploy_args(
            ServeOptions { port: Some(4000), ..Default::default() },
            &parse_args(s(&["--port", "6000", "--include", "/api"])).unwrap(),
        );
        assert_eq!((port, host.as_str()), (6000, "0.0.0.0"));
        assert_eq!(o.env.get("FYRQO_ROUTES_INCLUDE").map(String::as_str), Some("/api"));
    }
}
