//! Open a web link in the person's normal browser (or mail program).
use std::process::Command;

/// Only normal web / mail links, nothing that could be a file path or a program.
pub fn is_safe_link(url: &str) -> bool {
    let ok_scheme = url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:");
    ok_scheme && url.len() <= 2048 && !url.chars().any(|c| c.is_control() || c == ' ' || c == '"' || c == '<' || c == '>' || c == '^' || c == '`')
}

#[cfg(windows)]
fn spawn(url: &str) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // rundll32 hands the link to the default browser without going through a shell, so `&` is safe
    Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).creation_flags(CREATE_NO_WINDOW).spawn()
}

#[cfg(not(windows))]
fn spawn(url: &str) -> std::io::Result<std::process::Child> {
    Command::new("xdg-open").arg(url).spawn()
}

pub fn open_link(url: &str) -> bool {
    if !is_safe_link(url) { return false; }
    spawn(url).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn links() {
        assert!(is_safe_link("https://example.com/a?b=1&c=2"));
        assert!(is_safe_link("mailto:a@b.com"));
        assert!(!is_safe_link("file:///C:/Windows/system32/cmd.exe"));
        assert!(!is_safe_link("C:\\x.exe"));
        assert!(!is_safe_link("https://a.com/ b"));
        assert!(!is_safe_link("https://a.com/\"&calc"));
        assert!(!is_safe_link(""));
    }
}
