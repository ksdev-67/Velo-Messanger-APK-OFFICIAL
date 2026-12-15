// Velo for Windows - the window is Microsoft WebView2 showing the same web app as the phone app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_window_state::StateFlags;

/// The page the browser shows for Google sign-in (written by desktop/prepare-desktop.mjs).
const SIGNIN_PAGE: &str = include_str!("signin.html");
const BRAND: &str = include_str!("../../brand.json");

static HIDE_TIP_SHOWN: AtomicBool = AtomicBool::new(false);

fn brand_title() -> String {
    serde_json::from_str::<serde_json::Value>(BRAND).ok()
        .and_then(|v| v["title"].as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| "Velo".to_string())
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GoogleTokens {
    id_token: String,
    access_token: Option<String>,
}

/// Google sign-in in the normal browser (see velo-core's signin.rs). Takes a few seconds to minutes.
#[tauri::command]
async fn google_sign_in(scopes: Vec<String>, login_hint: Option<String>) -> Result<GoogleTokens, String> {
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        velo_core::signin::sign_in(
            SIGNIN_PAGE,
            &scopes,
            login_hint.as_deref(),
            &|url| velo_core::opener::open_link(url),
            Duration::from_secs(300),
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    let (id_token, access_token) = outcome?;
    Ok(GoogleTokens { id_token, access_token })
}

/// A call to the Velo server, made by the app.
#[tauri::command]
async fn api_request(url: String, method: String, headers: HashMap<String, String>, body: Option<String>) -> Result<api::Reply, String> {
    tauri::async_runtime::spawn_blocking(move || api::request(&url, &method, &headers, body.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// A Windows notification.
#[tauri::command]
async fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if velo_core::opener::open_link(&url) { Ok(()) } else { Err("blocked".to_string()) }
}

/// The web page is up: show the window (it starts hidden so there is no white flash).
#[tauri::command]
fn page_ready(app: AppHandle) {
    show_main(&app);
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let title = brand_title();
    let open = MenuItem::with_id(app, "open", format!("Open {title}"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("velo-tray")
        .tooltip(&title)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // a second start only brings the running window forward
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![google_sign_in, api_request, notify, open_url, page_ready])
        .setup(|app| {
            build_tray(app)?;
            // safety net: if the page never reports ready, still show the window after a few seconds
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(8));
                show_main(&handle);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // the X button keeps Velo running in the tray so messages still arrive
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                    if !HIDE_TIP_SHOWN.swap(true, Ordering::SeqCst) {
                        let _ = window.app_handle().notification().builder()
                            .title(brand_title())
                            .body("Still running in the tray, so new messages keep arriving. Right-click the tray icon to quit.")
                            .show();
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Velo could not start");
}
