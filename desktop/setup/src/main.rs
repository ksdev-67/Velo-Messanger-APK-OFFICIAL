// Velo Setup - one small program that installs, updates and removes the Windows app.
//
//   Setup.exe                    install (shows the welcome screens)
//   Setup.exe --silent           install without any window (for tests / IT)   [--launch] starts the app after
//   Uninstall.exe                remove (the installer copies itself there)
//   Uninstall.exe --silent       remove without any window                       [--delete-data] also wipes local data
//
// Everything goes to the current user's folders, so no administrator rights (and no UAC prompt) are needed.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const BRAND: &str = include_str!("../../brand.json");
/// 8 bytes (size after unpacking) + the packed app. Empty when built without VELO_APP_EXE.
static PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.bin"));
/// Small picture used by Windows notifications (IconUri of the app id)
static NOTIFY_ICON: &[u8] = include_bytes!("../icons/icon.png");

const UNINSTALLER: &str = "Uninstall.exe";
const WEBVIEW2_GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

#[derive(Deserialize)]
struct Brand {
    title: String,
    id: String,
    exe: String,
    dir: String,
    #[serde(rename = "regKey")]
    reg_key: String,
    #[serde(rename = "filePrefix")]
    file_prefix: String,
    version: String,
    publisher: String,
    site: String,
}

fn brand() -> &'static Brand {
    static B: OnceLock<Brand> = OnceLock::new();
    B.get_or_init(|| serde_json::from_str(BRAND).expect("brand.json"))
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Install,
    Uninstall,
}

static MODE_UNINSTALL: AtomicBool = AtomicBool::new(false);
static REMOVED: AtomicBool = AtomicBool::new(false);

fn mode() -> Mode {
    if MODE_UNINSTALL.load(Ordering::SeqCst) { Mode::Uninstall } else { Mode::Install }
}

/// Decide what to do from the command line and from the file name (Uninstall.exe removes).
fn parse_mode(args: &[String], exe_name: &str) -> Mode {
    let by_name = exe_name.eq_ignore_ascii_case(UNINSTALLER);
    let by_flag = args.iter().any(|a| a == "--uninstall" || a == "/uninstall");
    if by_name || by_flag { Mode::Uninstall } else { Mode::Install }
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a.eq_ignore_ascii_case(flag))
}

/* ------------------------------------------------------------------ small helpers */

fn local_app_data() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

fn roaming_app_data() -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

fn install_dir() -> PathBuf {
    local_app_data().join("Programs").join(&brand().dir)
}

fn app_exe() -> PathBuf {
    install_dir().join(&brand().exe)
}

/// Where this installer's own web view keeps its files; removed when the installer closes.
fn setup_data_dir() -> PathBuf {
    std::env::temp_dir().join(format!("{}.setup-data", brand().id))
}

fn log(msg: &str) {
    let path = std::env::temp_dir().join(format!("{}-setup.log", brand().file_prefix));
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", msg);
    }
}

/// Run a helper program without flashing a console window.
fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null())
}

fn run(program: &str, args: &[&str]) -> Result<String, String> {
    let out = quiet(Command::new(program).args(args)).output().map_err(|e| format!("{}: {}", program, e))?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() { Ok(text) } else { Err(format!("{} failed ({})", program, out.status)) }
}

/// Single quotes inside a PowerShell '...' string are doubled.
fn ps_quote(s: &str) -> String {
    s.replace('\'', "''")
}

fn ps_path(p: &Path) -> String {
    ps_quote(&p.to_string_lossy())
}

fn powershell(script: &str) -> Result<String, String> {
    let full = format!("[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$ErrorActionPreference='Stop';{}", script);
    let out = quiet(Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", &full]))
        .output()
        .map_err(|e| format!("powershell: {}", e))?;
    let text = String::from_utf8_lossy(&out.stdout).trim_start_matches('\u{feff}').to_string();
    if out.status.success() { Ok(text) } else { Err(format!("powershell failed: {}", String::from_utf8_lossy(&out.stderr).trim())) }
}

/// The text of one value in `reg query` output ("    name    REG_SZ    value").
fn parse_reg_value(output: &str, name: &str) -> Option<String> {
    for line in output.lines() {
        let mut parts = line.split_whitespace();
        if parts.next() == Some(name) {
            let _kind = parts.next()?;
            let rest: Vec<&str> = parts.collect();
            return Some(rest.join(" "));
        }
    }
    None
}

fn reg_add(key: &str, name: &str, kind: &str, data: &str) -> Result<(), String> {
    run("reg", &["add", key, "/v", name, "/t", kind, "/d", data, "/f"]).map(|_| ())
}

fn uninstall_key() -> String {
    format!(r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{}", brand().reg_key)
}

fn aumid_key() -> String {
    format!(r"HKCU\Software\Classes\AppUserModelId\{}", brand().id)
}

fn installed_version() -> Option<String> {
    let out = run("reg", &["query", &uninstall_key(), "/v", "DisplayVersion"]).ok()?;
    parse_reg_value(&out, "DisplayVersion")
}

/// (Start menu "Programs" folder, Desktop folder) - the Desktop is often moved to OneDrive, so ask Windows.
fn shell_folders() -> (PathBuf, PathBuf) {
    let fallback_programs = roaming_app_data().join("Microsoft").join("Windows").join("Start Menu").join("Programs");
    let fallback_desktop = std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("Desktop");
    if let Ok(text) = powershell("[Environment]::GetFolderPath('Programs');[Environment]::GetFolderPath('DesktopDirectory')") {
        let lines: Vec<&str> = text.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
        if lines.len() >= 2 {
            return (PathBuf::from(lines[0]), PathBuf::from(lines[1]));
        }
    }
    (fallback_programs, fallback_desktop)
}

fn make_shortcut(lnk: &Path, target: &Path, work_dir: &Path) -> Result<(), String> {
    let script = format!(
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{}');$s.TargetPath='{}';$s.WorkingDirectory='{}';$s.IconLocation='{},0';$s.Description='{}';$s.Save()",
        ps_path(lnk),
        ps_path(target),
        ps_path(work_dir),
        ps_path(target),
        ps_quote(&brand().title)
    );
    powershell(&script).map(|_| ())
}

fn stop_app() {
    let _ = quiet(Command::new("taskkill").args(["/F", "/T", "/IM", &brand().exe])).output();
    std::thread::sleep(Duration::from_millis(700));
}

fn webview2_installed() -> bool {
    let keys = [
        format!(r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{}", WEBVIEW2_GUID),
        format!(r"HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients\{}", WEBVIEW2_GUID),
        format!(r"HKCU\Software\Microsoft\EdgeUpdate\Clients\{}", WEBVIEW2_GUID),
    ];
    for key in keys.iter() {
        if let Ok(out) = run("reg", &["query", key, "/v", "pv"]) {
            if let Some(v) = parse_reg_value(&out, "pv") {
                if !v.is_empty() && v != "0.0.0.0" {
                    return true;
                }
            }
        }
    }
    false
}

/// The window of both the installer and the app is Microsoft's web view. Windows 10/11 already have it;
/// if it is missing, fetch Microsoft's small installer and run it quietly.
fn ensure_webview2() -> Result<(), String> {
    if webview2_installed() {
        return Ok(());
    }
    log("WebView2 missing - downloading the Microsoft installer");
    let exe = std::env::temp_dir().join("MicrosoftEdgeWebview2Setup.exe");
    powershell(&format!(
        "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;(New-Object Net.WebClient).DownloadFile('https://go.microsoft.com/fwlink/p/?LinkId=2124703','{}')",
        ps_path(&exe)
    ))?;
    let _ = quiet(Command::new(&exe).args(["/silent", "/install"])).status();
    let _ = fs::remove_file(&exe);
    if webview2_installed() { Ok(()) } else { Err("Microsoft WebView2 could not be installed".to_string()) }
}

fn message_box(text: &str) {
    let _ = powershell(&format!(
        "Add-Type -AssemblyName PresentationFramework;[void][System.Windows.MessageBox]::Show('{}','{} Setup')",
        ps_quote(text),
        ps_quote(&brand().title)
    ));
}

/// Unpack the app to `dest` (through a .tmp file, so a failed install never leaves half an app).
fn extract_payload(payload: &[u8], dest: &Path, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    if payload.len() < 9 {
        return Err("This setup file does not contain the app (build problem).".to_string());
    }
    let mut size = [0u8; 8];
    size.copy_from_slice(&payload[..8]);
    let total = u64::from_le_bytes(size);
    let tmp = PathBuf::from(format!("{}.tmp", dest.display()));
    let mut out = fs::File::create(&tmp).map_err(|e| format!("Cannot write {}: {}", tmp.display(), e))?;
    let mut dec = DeflateDecoder::new(&payload[8..]);
    let mut buf = vec![0u8; 64 * 1024];
    let mut done = 0u64;
    loop {
        let n = dec.read(&mut buf).map_err(|e| format!("The setup file is damaged: {}", e))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("Cannot write the app: {}", e))?;
        done += n as u64;
        progress(done, total);
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    if done != total {
        let _ = fs::remove_file(&tmp);
        return Err("The setup file is damaged (size does not match).".to_string());
    }
    // the old exe may still be closing: try a few times
    let mut last = String::new();
    for _ in 0..12 {
        match fs::rename(&tmp, dest) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = e.to_string();
                std::thread::sleep(Duration::from_millis(400));
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(format!("Cannot replace the old app (is it still open?): {}", last))
}

fn copy_with_retry(from: &Path, to: &Path) -> Result<(), String> {
    if from == to {
        return Ok(());
    }
    let mut last = String::new();
    for _ in 0..10 {
        match fs::copy(from, to) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last = e.to_string();
                std::thread::sleep(Duration::from_millis(400));
            }
        }
    }
    Err(format!("Cannot copy {}: {}", to.display(), last))
}

/* ------------------------------------------------------------------ install / uninstall */

fn do_install(desktop_shortcut: bool, progress: &dyn Fn(u32, &str)) -> Result<(), String> {
    let b = brand();
    let dir = install_dir();
    log(&format!("install {} {} into {}", b.title, b.version, dir.display()));

    progress(4, "Getting ready");
    stop_app();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {}", dir.display(), e))?;

    progress(10, "Copying the app");
    let exe = app_exe();
    extract_payload(PAYLOAD, &exe, &|done, total| {
        let pct = 10 + (done.saturating_mul(55) / total.max(1)) as u32;
        progress(pct.min(65), "Copying the app");
    })?;
    fs::write(dir.join("icon.png"), NOTIFY_ICON).map_err(|e| format!("Cannot write the icon: {}", e))?;

    progress(68, "Adding the uninstaller");
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    copy_with_retry(&me, &dir.join(UNINSTALLER))?;

    progress(76, "Registering with Windows");
    let size_kb = (fs::metadata(&exe).map(|m| m.len()).unwrap_or(0) + fs::metadata(dir.join(UNINSTALLER)).map(|m| m.len()).unwrap_or(0)) / 1024;
    let key = uninstall_key();
    let uninstall_cmd = format!("\"{}\" --uninstall", dir.join(UNINSTALLER).display());
    let quiet_cmd = format!("{} --silent", uninstall_cmd);
    reg_add(&key, "DisplayName", "REG_SZ", &b.title)?;
    reg_add(&key, "DisplayVersion", "REG_SZ", &b.version)?;
    reg_add(&key, "Publisher", "REG_SZ", &b.publisher)?;
    reg_add(&key, "InstallLocation", "REG_SZ", &dir.to_string_lossy())?;
    reg_add(&key, "DisplayIcon", "REG_SZ", &exe.to_string_lossy())?;
    reg_add(&key, "UninstallString", "REG_SZ", &uninstall_cmd)?;
    reg_add(&key, "QuietUninstallString", "REG_SZ", &quiet_cmd)?;
    reg_add(&key, "URLInfoAbout", "REG_SZ", &b.site)?;
    reg_add(&key, "NoModify", "REG_DWORD", "1")?;
    reg_add(&key, "NoRepair", "REG_DWORD", "1")?;
    reg_add(&key, "EstimatedSize", "REG_DWORD", &size_kb.to_string())?;
    // lets Windows notifications show the app's name and picture
    let akey = aumid_key();
    reg_add(&akey, "DisplayName", "REG_SZ", &b.title)?;
    reg_add(&akey, "IconUri", "REG_SZ", &dir.join("icon.png").to_string_lossy())?;

    progress(88, "Creating shortcuts");
    let (programs, desktop) = shell_folders();
    let _ = fs::create_dir_all(&programs);
    make_shortcut(&programs.join(format!("{}.lnk", b.title)), &exe, &dir)?;
    let desktop_link = desktop.join(format!("{}.lnk", b.title));
    if desktop_shortcut {
        make_shortcut(&desktop_link, &exe, &dir)?;
    } else {
        let _ = fs::remove_file(&desktop_link);
    }

    progress(100, "Done");
    log("install ok");
    Ok(())
}

fn do_uninstall(delete_data: bool, progress: &dyn Fn(u32, &str)) -> Result<(), String> {
    let b = brand();
    let dir = install_dir();
    log(&format!("uninstall {} (delete data: {})", b.title, delete_data));

    progress(8, "Closing the app");
    stop_app();

    progress(30, "Removing shortcuts");
    let (programs, desktop) = shell_folders();
    let _ = fs::remove_file(programs.join(format!("{}.lnk", b.title)));
    let _ = fs::remove_file(desktop.join(format!("{}.lnk", b.title)));

    progress(55, "Cleaning Windows entries");
    let _ = run("reg", &["delete", &uninstall_key(), "/f"]);
    let _ = run("reg", &["delete", &aumid_key(), "/f"]);

    progress(75, "Removing files");
    let _ = fs::remove_file(dir.join(&b.exe));
    let _ = fs::remove_file(dir.join("icon.png"));
    if delete_data {
        let _ = fs::remove_dir_all(local_app_data().join(&b.id));
        let _ = fs::remove_dir_all(roaming_app_data().join(&b.id));
    }
    // Uninstall.exe is running right now; the folder is removed a moment after this program closes
    REMOVED.store(true, Ordering::SeqCst);

    progress(100, "Done");
    log("uninstall ok");
    Ok(())
}

/// Delete folders a few seconds after this program has exited.
#[cfg(windows)]
fn cleanup_later(dirs: &[PathBuf]) {
    use std::os::windows::process::CommandExt;
    let mut script = String::from("ping -n 4 127.0.0.1 >nul");
    for d in dirs {
        script.push_str(&format!(" & rmdir /s /q \"{}\"", d.display()));
    }
    let _ = Command::new("cmd")
        .raw_arg(format!("/D /C \"{}\"", script))
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

#[cfg(not(windows))]
fn cleanup_later(_dirs: &[PathBuf]) {}

fn leave_and_clean() {
    let mut dirs = vec![setup_data_dir()];
    if mode() == Mode::Uninstall && REMOVED.load(Ordering::SeqCst) {
        dirs.push(install_dir());
    }
    cleanup_later(&dirs);
}

/* ------------------------------------------------------------------ commands used by the screens */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    mode: &'static str,
    install_dir: String,
    installed_version: Option<String>,
    app_mb: f64,
}

#[tauri::command]
fn get_info() -> Info {
    let total = if PAYLOAD.len() >= 8 {
        let mut s = [0u8; 8];
        s.copy_from_slice(&PAYLOAD[..8]);
        u64::from_le_bytes(s)
    } else {
        0
    };
    Info {
        mode: if mode() == Mode::Uninstall { "uninstall" } else { "install" },
        install_dir: install_dir().to_string_lossy().to_string(),
        installed_version: installed_version(),
        app_mb: (total as f64 / 1_048_576.0 * 10.0).round() / 10.0,
    }
}

#[derive(Serialize, Clone)]
struct Progress {
    pct: u32,
    text: String,
}

#[tauri::command]
async fn install(app: AppHandle, desktop_shortcut: bool) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = do_install(desktop_shortcut, &|pct, text| {
            let _ = handle.emit("progress", Progress { pct, text: text.to_string() });
        });
        if let Err(e) = &result {
            log(&format!("install failed: {}", e));
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn uninstall(app: AppHandle, delete_data: bool) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = do_uninstall(delete_data, &|pct, text| {
            let _ = handle.emit("progress", Progress { pct, text: text.to_string() });
        });
        if let Err(e) = &result {
            log(&format!("uninstall failed: {}", e));
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

fn start_app() -> Result<(), String> {
    let exe = app_exe();
    if !exe.exists() {
        return Err("The app is not installed".to_string());
    }
    let mut cmd = Command::new(&exe);
    cmd.current_dir(install_dir()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn launch_app() -> Result<(), String> {
    start_app()
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if velo_core::opener::open_link(&url) { Ok(()) } else { Err("blocked".to_string()) }
}

#[tauri::command]
fn finish(app: AppHandle) {
    leave_and_clean();
    app.exit(0);
}

#[tauri::command]
fn ui_ready(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/* ------------------------------------------------------------------ main */

fn run_silent(args: &[String]) -> i32 {
    let noop = |_: u32, _: &str| {};
    let result = if mode() == Mode::Uninstall {
        do_uninstall(has_flag(args, "--delete-data"), &noop).map(|_| {
            leave_and_clean();
        })
    } else {
        ensure_webview2().and_then(|_| do_install(true, &noop)).and_then(|_| {
            if has_flag(args, "--launch") { start_app() } else { Ok(()) }
        })
    };
    match result {
        Ok(()) => 0,
        Err(e) => {
            log(&format!("silent run failed: {}", e));
            1
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let exe_name = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_default();
    if parse_mode(&args, &exe_name) == Mode::Uninstall {
        MODE_UNINSTALL.store(true, Ordering::SeqCst);
    }

    if has_flag(&args, "--silent") || has_flag(&args, "/silent") {
        std::process::exit(run_silent(&args));
    }

    if mode() == Mode::Install {
        if let Err(e) = ensure_webview2() {
            log(&format!("webview2: {}", e));
            message_box("Velo needs Microsoft WebView2 to run, and it could not be installed automatically. Please connect to the internet and run this setup again.");
            std::process::exit(1);
        }
    }

    tauri::Builder::default()
        .setup(|app| {
            // keep the installer's web view files in a temp folder that is deleted when it closes
            let config = app.config().app.windows.first().cloned().ok_or("no window in config")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
                .data_directory(setup_data_dir())
                .build()?;
            // show the window as soon as the page is ready, or after a few seconds anyway
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(6));
                ui_ready(handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_info, install, uninstall, launch_app, open_url, finish, ui_ready])
        .run(tauri::generate_context!())
        .expect("error while running the setup");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(raw: &[u8]) -> Vec<u8> {
        let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
        enc.write_all(raw).unwrap();
        let mut v = (raw.len() as u64).to_le_bytes().to_vec();
        v.extend(enc.finish().unwrap());
        v
    }

    #[test]
    fn unpacks_the_app() {
        let raw: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let dir = std::env::temp_dir().join(format!("velo-setup-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("App.exe");
        extract_payload(&pack(&raw), &dest, &|_, _| {}).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), raw);
        assert!(!dir.join("App.exe.tmp").exists());
        // installing again over an existing file works too
        extract_payload(&pack(&raw), &dest, &|_, _| {}).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_empty_or_damaged_payloads() {
        let dest = std::env::temp_dir().join("velo-never-written.exe");
        assert!(extract_payload(&[], &dest, &|_, _| {}).is_err());
        let mut bad = pack(&[7u8; 10_000]);
        bad[0] = 99; // wrong size in the header
        assert!(extract_payload(&bad, &dest, &|_, _| {}).is_err());
        assert!(!dest.exists());
    }

    #[test]
    fn modes() {
        let none: Vec<String> = vec![];
        assert_eq!(parse_mode(&none, "Velo-Business-Setup-1.0.0.exe"), Mode::Install);
        assert_eq!(parse_mode(&none, "Uninstall.exe"), Mode::Uninstall);
        assert_eq!(parse_mode(&none, "uninstall.EXE"), Mode::Uninstall);
        assert_eq!(parse_mode(&["--uninstall".to_string()], "setup.exe"), Mode::Uninstall);
        assert_eq!(parse_mode(&["--silent".to_string()], "setup.exe"), Mode::Install);
    }

    #[test]
    fn quoting_and_registry_text() {
        assert_eq!(ps_quote("O'Brien"), "O''Brien");
        let out = "\r\nHKEY_CURRENT_USER\\Software\\X\r\n    DisplayVersion    REG_SZ    1.0.0\r\n    pv    REG_SZ    130.0.2849.80\r\n";
        assert_eq!(parse_reg_value(out, "DisplayVersion").as_deref(), Some("1.0.0"));
        assert_eq!(parse_reg_value(out, "pv").as_deref(), Some("130.0.2849.80"));
        assert_eq!(parse_reg_value(out, "nothing"), None);
        let spaced = "    InstallLocation    REG_SZ    C:\\Users\\A B\\Programs\r\n";
        assert_eq!(parse_reg_value(spaced, "InstallLocation").as_deref(), Some("C:\\Users\\A B\\Programs"));
    }

    #[test]
    fn brand_file_is_valid() {
        let b = brand();
        assert!(b.exe.ends_with(".exe"));
        assert!(!b.dir.contains(['\\', '/', '"']));
        assert!(b.id.starts_with("ks.dev."));
        assert!(!b.reg_key.is_empty() && !b.file_prefix.is_empty() && !b.site.is_empty());
    }
}
