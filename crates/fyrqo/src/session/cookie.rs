//! `Set-Cookie` as text: the session's cookie and `ctx.cookies` write it the same way, on both runtimes.

/// `Thu, 01 Jan 1970 00:00:00 GMT` for a time in milliseconds (what `Date.prototype.toUTCString` gives).
pub fn http_date(ms: f64) -> String {
    const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let secs = (ms / 1000.0).floor() as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{}, {d:02} {} {y:04} {:02}:{:02}:{:02} GMT",
        DAYS[days.rem_euclid(7) as usize],
        MONTHS[(m - 1) as usize],
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn capital(s: &str) -> String {
    let mut c = s.chars();
    c.next().map_or_else(String::new, |f| f.to_ascii_uppercase().to_string() + c.as_str())
}

/// A `Set-Cookie` value, as `ctx.cookies.set` writes it on the TypeScript runtime; `None` (with a message on
/// stderr) for a cookie browsers would refuse.
pub fn cookie_line(name: &str, value: &str, options: &crate::js::Value) -> Option<String> {
    use crate::js::Value;
    let opt = |k: &str| match options.get(k) {
        Value::Undefined | Value::Null => None,
        v => Some(v),
    };
    let flag = |k: &str, default: bool| opt(k).map_or(default, |v| v.truthy());
    let same_site = opt("sameSite").map_or_else(|| "lax".to_string(), |v| v.to_js_string());
    let secure = flag("secure", true);
    let path = opt("path").map_or_else(|| "/".to_string(), |v| v.to_js_string());
    let domain = opt("domain").map(|v| v.to_js_string()).filter(|domain| !domain.is_empty());
    let refuse = |why: &str| {
        eprintln!("[fyrqo] cookie {name}: {why}");
        None
    };
    if !crate::http_rules::is_cookie_name(name) {
        return refuse("invalid name");
    }
    if same_site == "none" && !secure {
        return refuse("SameSite=None needs Secure");
    }
    if name.starts_with("__Host-") && (!secure || domain.is_some() || path != "/") {
        return refuse("a __Host- cookie needs Secure, Path=/ and no Domain");
    }
    if name.starts_with("__Secure-") && !secure {
        return refuse("a __Secure- cookie needs Secure");
    }
    let mut out = format!("{name}={}", crate::router::encode_uri_component(value));
    if let Some(v) = opt("maxAge") {
        out += &format!("; Max-Age={}", v.to_number().floor() as i64);
    }
    if let Some(v) = opt("expires") {
        out += &format!("; Expires={}", http_date(v.to_number()));
    }
    if let Some(d) = &domain {
        out += &format!("; Domain={d}");
    }
    out += &format!("; Path={path}");
    if secure {
        out += "; Secure";
    }
    if flag("httpOnly", true) {
        out += "; HttpOnly";
    }
    out += &format!("; SameSite={}", capital(&same_site));
    if flag("partitioned", false) {
        out += "; Partitioned";
    }
    if let Some(p) = opt("priority") {
        out += &format!("; Priority={}", capital(&p.to_js_string()));
    }
    if crate::response::header_value(&out).is_none() {
        return refuse("its path, its domain or another option has a character that no header can hold");
    }
    Some(out)
}
