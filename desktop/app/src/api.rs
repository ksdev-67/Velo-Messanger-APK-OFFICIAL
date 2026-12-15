//! Calls to the Velo server (one-time codes, push alerts, call tokens) are made here, by the app,
//! not by the web page - a desktop window has no web address the server could allow.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

/// The only server the page may reach through this door.
const ALLOWED_PREFIX: &str = "https://ks-velo-api.vercel.app/";

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub status: u16,
    pub body: String,
    pub content_type: Option<String>,
}

pub fn request(url: &str, method: &str, headers: &HashMap<String, String>, body: Option<&str>) -> Result<Reply, String> {
    if !url.starts_with(ALLOWED_PREFIX) { return Err("blocked".into()); }
    let method = method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "DELETE") { return Err("blocked".into()); }

    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    let agent = ureq::AgentBuilder::new().tls_connector(Arc::new(tls)).timeout(Duration::from_secs(25)).build();
    let mut req = agent.request(&method, url);
    for (k, v) in headers {
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "host" | "content-length" | "origin" | "referer" | "connection" | "cookie") { continue; }
        req = req.set(k, v);
    }
    let result = match body {
        Some(b) => req.send_string(b),
        None => req.call(),
    };
    // 4xx / 5xx answers are normal answers for the page (it reads the error text), only network problems are errors
    let resp = match result {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(e.to_string()),
    };
    let status = resp.status();
    let content_type = resp.header("content-type").map(|s| s.to_string());
    let body = resp.into_string().map_err(|e| e.to_string())?;
    Ok(Reply { status, body, content_type })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_velo_server() {
        let h = HashMap::new();
        assert_eq!(request("https://evil.example/x", "GET", &h, None).unwrap_err(), "blocked");
        assert_eq!(request("https://ks-velo-api.vercel.app.evil.example/x", "GET", &h, None).unwrap_err(), "blocked");
        assert_eq!(request("https://ks-velo-api.vercel.app/api/x", "TRACE", &h, None).unwrap_err(), "blocked");
    }
}
