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

const FLAGS: &str = "--port, --host, --include, --exclude, --workers, --usage and --jobs";

/// An option of the server among the app's own. A package manager may have written the `--` before it:
/// `pnpm start -- --exclude /admin` would serve what it should leave out.
fn misplaced(own: &[String]) -> Option<String> {
    let names: Vec<&str> = own.iter().filter_map(|arg| arg.split('=').next()).collect();
    let late = FLAGS.split([',', ' ']).find(|name| name.starts_with("--") && names.contains(name))?;
    Some(format!("[fyrqo] {late} stands after `--`, where only the app's own options go: write it before the `--`"))
}

/// Whether an argument is an option: `--name` or `-n`, with or without a value. A word or a number is none.
fn is_option(arg: &str) -> bool {
    let name = arg.strip_prefix("--").or_else(|| arg.strip_prefix('-')).unwrap_or_default();
    name.starts_with(|c: char| c.is_ascii_alphabetic())
}

/// Two lists of paths as one: both count when an option is given twice.
fn joined(before: Option<String>, list: String) -> String {
    before.map_or(list.clone(), |b| format!("{b},{list}"))
}

/// A port as it is written in `name`, an option or a variable: a number in digits, as the TypeScript server reads it.
fn port_of(name: &str, text: &str) -> Result<u16, String> {
    let digits = text.trim();
    let port = digits.parse().ok().filter(|_| !digits.starts_with('+'));
    port.ok_or_else(|| format!("[fyrqo] invalid {name} \"{text}\": a port is a whole number from 0 to 65535"))
}

/// Parses `--port 8080`, `--host=127.0.0.1`, `--include /api`, `--workers 4`. Words are ignored. An option it does not
/// know is an error, since `--exlude /admin` would serve what it should leave out. What follows `--` is the app's.
pub fn parse_args<I: IntoIterator<Item = String>>(argv: I) -> Result<Args, String> {
    let mut argv: Vec<String> = argv.into_iter().collect();
    let own = argv.iter().position(|arg| arg == "--").map(|at| argv.split_off(at));
    if let Some(problem) = misplaced(&own.unwrap_or_default()) {
        return Err(problem);
    }
    let mut out = Args::default();
    let mut i = 0;
    while i < argv.len() {
        let arg = &argv[i];
        if !is_option(arg) {
            i += 1;
            continue;
        }
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) => (n.to_string(), Some(v.to_string())),
            None => (arg.clone(), None),
        };
        let mut value = || -> Result<String, String> {
            let given = inline.clone().or_else(|| {
                i += 1;
                argv.get(i).filter(|v| !v.starts_with("--")).cloned()
            });
            // An empty one is a variable that is not set. Commas alone are an empty list.
            let lists = name == "--include" || name == "--exclude";
            given
                .filter(|v| !v.is_empty() && !(lists && v.split(',').all(|path| path.trim().is_empty())))
                .ok_or_else(|| format!("[fyrqo] {name} needs a value"))
        };
        match name.as_str() {
            "--port" => out.port = Some(port_of(&name, &value()?)?),
            "--host" => out.host = Some(value()?),
            "--include" => out.include = Some(joined(out.include, value()?)),
            "--exclude" => out.exclude = Some(joined(out.exclude, value()?)),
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
            _ => {
                return Err(format!(
                    "[fyrqo] unknown option {name}: a server reads {FLAGS}. What follows `--` is the app's own."
                ));
            }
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

/// `--port`, or what `PORT` holds. One that is no port stops the start: nobody would look for the server on 3000.
pub(crate) fn deploy_port(args: &Args, env: Option<&str>) -> Result<Option<u16>, String> {
    let env = env.filter(|v| args.port.is_none() && !v.trim().is_empty());
    Ok(args.port.or(env.map(|v| port_of(d::ENV_PORT, v)).transpose()?))
}

/// `--port` / `PORT` and `--host` / `HOST`: the address given at deploy time, when one is. It wins over
/// `server.listen` (RFC 0031 §4).
pub fn deploy_address(args: &Args) -> (Option<u16>, Option<String>) {
    let port = deploy_port(args, std::env::var(d::ENV_PORT).ok().as_deref()).unwrap_or_default();
    let env_host = std::env::var(d::ENV_HOST).ok().filter(|h| !h.is_empty());
    (port, args.host.clone().or(env_host))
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
    fn a_port_is_a_number_in_digits() {
        // As on the TypeScript server (`packages/fyrqo/test/serve/proxy-args.test.ts`).
        let from_env = |env: &str| deploy_port(&Args::default(), Some(env));
        for given in ["x", "0x50", "1e3", "80.0", "-1", "+80", "65536"] {
            let why = format!("\"{given}\": a port is a whole number from 0 to 65535");
            let option = parse_args(vec![format!("--port={given}")]);
            assert_eq!(option.unwrap_err(), format!("[fyrqo] invalid --port {why}"));
            assert_eq!(from_env(given).unwrap_err(), format!("[fyrqo] invalid PORT {why}"));
            assert_eq!(deploy_port(&Args { port: Some(80), ..Default::default() }, Some(given)), Ok(Some(80)));
        }
        // `set PORT=8080 && app` on Windows gives the space, too.
        assert_eq!([from_env("8080 "), from_env(" "), from_env("")], [Ok(Some(8080)), Ok(None), Ok(None)]);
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
        assert!(parse_args(s(&["--mode", "api"])).unwrap_err().contains("--mode is gone"));
        assert!(mode_gone(Some("api")).unwrap().contains("FYRQO_ROUTES_INCLUDE"));
        assert_eq!([mode_gone(None), mode_gone(Some(""))], [None, None]);
        assert_eq!(parse_args(s(&["--jobs", "only"])).unwrap().jobs, Some(crate::spec::JobsMode::Only));
        assert!(parse_args(s(&["--jobs=sometimes"])).unwrap_err().contains("--jobs must be"));
        assert_eq!(parse_args(s(&["--host"])).unwrap_err(), "[fyrqo] --host needs a value");
        for args in
            [&["--exclude", ""][..], &["--exclude="], &["--exclude", " , "], &["--exclude", "--port"], &["--exclude"]]
        {
            assert_eq!(parse_args(s(args)).unwrap_err(), "[fyrqo] --exclude needs a value");
        }
        assert_eq!(
            parse_args(s(&["--exlude=/admin"])).unwrap_err(),
            "[fyrqo] unknown option --exlude: a server reads --port, --host, --include, --exclude, --workers, --usage \
             and --jobs. What follows `--` is the app's own."
        );
        assert!(parse_args(s(&["-p", "80"])).unwrap_err().contains("unknown option -p:"));
        let both = parse_args(s(&["--exclude", "/a=b", "-5", "--exclude=/c=d", "--", "--own"])).unwrap();
        assert_eq!(both, Args { exclude: Some("/a=b,/c=d".into()), ..Default::default() });
        // A package manager may have written the `--` (`packages/fyrqo/test/serve/proxy-args.test.ts`).
        for late in ["--port", "--host", "--include", "--exclude=/admin", "--workers", "--usage", "--jobs"] {
            let name = late.split('=').next().unwrap_or_default();
            assert_eq!(
                parse_args(s(&["--port", "80", "--", "--own", late, "x"])).unwrap_err(),
                format!(
                    "[fyrqo] {name} stands after `--`, where only the app's own options go: write it before the `--`"
                )
            );
        }
        assert_eq!(parse_args(s(&["--", "--own", "--port-of-mine=1", "port"])).unwrap(), Args::default());
        let (o, port, host) = with_deploy_args(
            ServeOptions { port: Some(4000), ..Default::default() },
            &parse_args(s(&["--port", "6000", "--include", "/api"])).unwrap(),
        );
        assert_eq!((port, host.as_str()), (6000, "0.0.0.0"));
        assert_eq!(o.env.get("FYRQO_ROUTES_INCLUDE").map(String::as_str), Some("/api"));
    }
}
