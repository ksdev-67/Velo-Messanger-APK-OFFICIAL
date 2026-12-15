//! Google sign-in for the Windows app.
//!
//! Google does not allow its sign-in page inside an embedded window, so the app starts a tiny web
//! server that only listens on this PC (127.0.0.1), opens `http://localhost:<port>/` in the normal
//! browser, and the page there signs in with Firebase exactly like the Velo website does. The
//! page hands the Google token back to this server, which returns it to the app.
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tiny_http::{Header, Method, Request, Response, Server};

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// A new sign-in attempt stops any older one that is still waiting.
fn next_generation() -> u64 { GENERATION.fetch_add(1, Ordering::SeqCst) + 1 }

fn random_state() -> String {
    let mut out = String::new();
    for _ in 0..3 {
        let mut h = RandomState::new().build_hasher();
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

pub fn encode(s: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~' { o.push(b as char); } else { o.push_str(&format!("%{:02X}", b)); }
    }
    o
}

fn header_value(req: &Request, name: &str) -> Option<String> {
    req.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str().to_string())
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let q = url.split_once('?')?.1;
    q.split('&').filter_map(|p| p.split_once('=')).find(|(k, _)| *k == key).map(|(_, v)| v.to_string())
}

fn path_of(url: &str) -> &str { url.split('?').next().unwrap_or("/") }

fn text(code: u16, body: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(body.to_string()).with_status_code(code)
        .with_header(Header::from_bytes(&b"Content-Type"[..], &b"text/plain; charset=utf-8"[..]).unwrap())
        .with_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap())
}

fn html(body: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(body.to_string())
        .with_header(Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]).unwrap())
        .with_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap())
        .with_header(Header::from_bytes(&b"Referrer-Policy"[..], &b"no-referrer"[..]).unwrap())
}

/// Result: (Google ID token, optional access token)
pub type Tokens = (String, Option<String>);

/// Runs one sign-in. `open` receives the page address and must open it in the browser.
pub fn sign_in(page: &str, scopes: &[String], hint: Option<&str>, open: &dyn Fn(&str) -> bool, timeout: Duration) -> Result<Tokens, String> {
    let me = next_generation();
    let server = Server::http("127.0.0.1:0").map_err(|e| format!("Could not start the sign-in helper: {e}"))?;
    let port = server.server_addr().to_ip().ok_or("Could not start the sign-in helper")?.port();
    let state = random_state();
    let url = format!("http://localhost:{}/?s={}&scopes={}&hint={}", port, state, encode(&scopes.join(" ")), encode(hint.unwrap_or("")));
    if !open(&url) { return Err("Could not open your browser".into()); }

    let origin = format!("http://localhost:{port}");
    let deadline = Instant::now() + timeout;
    loop {
        if GENERATION.load(Ordering::SeqCst) != me { return Err("cancelled".into()); }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() { return Err("Sign-in timed out".into()); }
        let mut req = match server.recv_timeout(left.min(Duration::from_millis(400))) {
            Ok(Some(r)) => r,
            Ok(None) => continue,
            Err(e) => return Err(format!("sign-in helper stopped: {e}")),
        };
        // only this PC's own browser may talk to the helper (blocks DNS-rebinding tricks)
        let host_ok = header_value(&req, "Host").map(|h| h == format!("localhost:{port}") || h == format!("127.0.0.1:{port}")).unwrap_or(false);
        let origin_ok = header_value(&req, "Origin").map(|o| o == origin).unwrap_or(true);
        let url_s = req.url().to_string();
        let path = path_of(&url_s).to_string();
        if !host_ok || !origin_ok { let _ = req.respond(text(403, "Not allowed")); continue; }
        if path == "/favicon.ico" { let _ = req.respond(text(204, "")); continue; }
        if query_param(&url_s, "s").as_deref() != Some(state.as_str()) { let _ = req.respond(text(403, "This sign-in link is not valid any more. Go back to Velo and try again.")); continue; }
        match (req.method().clone(), path.as_str()) {
            (Method::Get, "/") => { let _ = req.respond(html(page)); }
            (Method::Post, "/done") | (Method::Post, "/fail") => {
                let mut body = String::new();
                let _ = req.as_reader().take(64 * 1024).read_to_string(&mut body);
                let v: serde_json::Value = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
                if path == "/fail" {
                    let msg = v.get("message").and_then(|m| m.as_str()).unwrap_or("Google sign-in failed").to_string();
                    let _ = req.respond(text(200, "ok"));
                    return Err(msg);
                }
                let id = v.get("idToken").and_then(|t| t.as_str()).unwrap_or("").to_string();
                let acc = v.get("accessToken").and_then(|t| t.as_str()).map(|s| s.to_string()).filter(|s| !s.is_empty());
                if id.is_empty() { let _ = req.respond(text(400, "missing token")); continue; }
                let _ = req.respond(text(200, "ok"));
                return Ok((id, acc));
            }
            _ => { let _ = req.respond(text(404, "Not found")); }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::sync::{Arc, Mutex};
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());   // a new sign-in cancels an older one, so tests must not overlap

    fn http(port: u16, method: &str, target: &str, host: &str, origin: Option<&str>, body: &str) -> (u16, String) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut req = format!("{method} {target} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
        if let Some(o) = origin { req.push_str(&format!("Origin: {o}\r\n")); }
        req.push_str("\r\n"); req.push_str(body);
        s.write_all(req.as_bytes()).unwrap();
        let mut out = String::new(); s.read_to_string(&mut out).unwrap();
        let code: u16 = out.split(' ').nth(1).unwrap().parse().unwrap();
        (code, out.split("\r\n\r\n").nth(1).unwrap_or("").to_string())
    }

    fn port_state(url: &str) -> (u16, String) {
        let rest = url.strip_prefix("http://localhost:").unwrap();
        let port: u16 = rest.split('/').next().unwrap().parse().unwrap();
        (port, query_param(url, "s").unwrap())
    }

    #[test]
    fn good_sign_in() {
        let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
        let s2 = seen.clone();
        let opener = move |url: &str| -> bool {
            let url = url.to_string(); let s3 = s2.clone();
            std::thread::spawn(move || {
                let (port, st) = port_state(&url);
                let h = format!("localhost:{port}");
                let (c, b) = http(port, "GET", &format!("/?s={st}"), &h, None, "");
                s3.lock().unwrap().push(format!("page {c} {b}"));
                let (c, _) = http(port, "GET", "/?s=wrong", &h, None, "");
                s3.lock().unwrap().push(format!("wrong-state {c}"));
                let (c, _) = http(port, "GET", &format!("/?s={st}"), "evil.example:80", None, "");
                s3.lock().unwrap().push(format!("evil-host {c}"));
                let (c, _) = http(port, "POST", &format!("/done?s={st}"), &h, Some("http://evil.example"), "{\"idToken\":\"x\"}");
                s3.lock().unwrap().push(format!("evil-origin {c}"));
                let (c, _) = http(port, "POST", &format!("/done?s={st}"), &h, Some(&format!("http://localhost:{port}")), "{\"idToken\":\"ID.TOKEN\",\"accessToken\":\"ACC\"}");
                s3.lock().unwrap().push(format!("done {c}"));
            });
            true
        };
        let r = sign_in("<html>PAGE</html>", &["a b".to_string()], Some("me@x.com"), &opener, Duration::from_secs(10)).unwrap();
        assert_eq!(r, ("ID.TOKEN".to_string(), Some("ACC".to_string())));
        std::thread::sleep(Duration::from_millis(300));
        let log = seen.lock().unwrap().join("|");
        assert!(log.contains("page 200 <html>PAGE</html>"), "{log}");
        assert!(log.contains("wrong-state 403"), "{log}");
        assert!(log.contains("evil-host 403"), "{log}");
        assert!(log.contains("evil-origin 403"), "{log}");
        assert!(log.contains("done 200"), "{log}");
    }

    #[test]
    fn page_failure_and_timeout() {
        let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let opener = |url: &str| -> bool {
            let url = url.to_string();
            std::thread::spawn(move || {
                let (port, st) = port_state(&url);
                http(port, "POST", &format!("/fail?s={st}"), &format!("localhost:{port}"), None, "{\"message\":\"boom\"}");
            });
            true
        };
        assert_eq!(sign_in("p", &[], None, &opener, Duration::from_secs(10)).unwrap_err(), "boom");
        assert_eq!(sign_in("p", &[], None, &|_| true, Duration::from_millis(600)).unwrap_err(), "Sign-in timed out");
        assert!(sign_in("p", &[], None, &|_| false, Duration::from_secs(1)).is_err());
    }

    #[test]
    fn url_is_encoded() {
        assert_eq!(encode("a b/c@d"), "a%20b%2Fc%40d");
    }
}
