//! Deploy-time flags and environment: `--port`, `--host`, `--mode`, `--workers`, `PORT`, `HOST`.

use crate::capacity::{Workers, parse_workers};
use crate::options::ServeOptions;
use fyrqo::defaults as d;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Args {
    pub port: Option<u16>,
    pub host: Option<String>,
    pub mode: Option<String>,
    /// `--workers`: worker threads (read before the runtime starts, by `capacity::runtime`).
    pub workers: Option<Workers>,
}

/// Parses `--port 8080`, `--host=127.0.0.1`, `--mode api`, `--workers 4`; other arguments are ignored.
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
            "--mode" => {
                let m = value()?;
                if m != "app" && m != "api" {
                    return Err(format!("[fyrqo] --mode must be app or api, got \"{m}\""));
                }
                out.mode = Some(m);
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

/// Flags beat env, env beats options, options beat defaults; `--mode` becomes an env binding.
pub fn with_deploy_args(mut options: ServeOptions, args: &Args) -> (ServeOptions, u16, String) {
    let env_port = std::env::var(d::ENV_PORT).ok().and_then(|p| p.parse::<u16>().ok());
    let port = args.port.or(env_port).or(options.port).unwrap_or(u16::try_from(d::SERVER_PORT).unwrap_or(3000));
    let host = args
        .host
        .clone()
        .or_else(|| std::env::var(d::ENV_HOST).ok())
        .or_else(|| options.host.clone())
        .unwrap_or_else(|| d::SERVER_HOST.to_string());
    if let Some(m) = &args.mode {
        options.env.insert(d::ENV_MODE.to_string(), m.clone());
    }
    (options, port, host)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_string()).collect()
    }
    #[test]
    fn flags() {
        assert_eq!(
            parse_args(s(&["--port", "8080", "--host=127.0.0.1", "--mode", "api", "x"])).unwrap(),
            Args { port: Some(8080), host: Some("127.0.0.1".into()), mode: Some("api".into()), workers: None }
        );
        assert_eq!(parse_args(s(&["--workers=auto"])).unwrap().workers, Some(Workers::Auto));
        assert!(parse_args(s(&["--workers", "0"])).unwrap_err().contains("--workers must be"));
        assert_eq!(parse_args(s(&["--port", "x"])).unwrap_err(), "[fyrqo] invalid --port");
        assert!(parse_args(s(&["--mode", "web"])).unwrap_err().contains("--mode must be app or api"));
        assert_eq!(parse_args(s(&["--host"])).unwrap_err(), "[fyrqo] --host needs a value");
        let (o, port, host) = with_deploy_args(
            ServeOptions { port: Some(4000), ..Default::default() },
            &parse_args(s(&["--port", "6000", "--mode", "api"])).unwrap(),
        );
        assert_eq!((port, host.as_str()), (6000, "0.0.0.0"));
        assert_eq!(o.env.get("FYRQO_MODE").map(String::as_str), Some("api"));
    }
}
