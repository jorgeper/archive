use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{App, AppHandle, Manager};

const TRAY_ID: &str = "main";

/// The dock badge for `count` needs-you items: none at zero.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn badge_count(count: u32) -> Option<i64> {
    (count > 0).then_some(i64::from(count))
}

/// The tray title for `count`: the number, or empty at zero.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn badge_title(count: u32) -> String {
    if count == 0 {
        String::new()
    } else {
        count.to_string()
    }
}

/// Shows, unminimizes and focuses the main window.
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The tray icon (the app icon) with `Open Ando` and `Quit`.
pub fn build(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "tray-open", "Open Ando", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID).tooltip("Ando").menu(&menu).on_menu_event(|app, event| {
        match event.id().as_ref() {
            "tray-open" => show_main(app),
            "tray-quit" => app.exit(0),
            _ => {}
        }
    });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// The needs-you count on the dock badge and the tray title (macOS; a no-op elsewhere).
#[tauri::command]
pub fn set_badge(app: AppHandle, count: u32) {
    #[cfg(target_os = "macos")]
    {
        if let Some(window) = app.get_webview_window("main") {
            if let Err(err) = window.set_badge_count(badge_count(count)) {
                eprintln!("ando: set badge {count}: {err}");
            }
        }
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            if let Err(err) = tray.set_title(Some(badge_title(count))) {
                eprintln!("ando: set tray title {count}: {err}");
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, count);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_clears_the_badge_and_the_title() {
        assert_eq!(badge_count(0), None);
        assert_eq!(badge_title(0), "");
        assert_eq!(badge_count(3), Some(3));
        assert_eq!(badge_title(3), "3");
    }
}
