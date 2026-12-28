pub mod editor;
pub mod home;
pub mod process;
pub mod transport;
mod tray;

use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Runtime};

/// The menu bar: `Ando` (About, Preferences…, Quit), `Edit` (the standard items, so ⌘C/⌘V work in inputs),
/// `View` (Command palette) and `Window`. Preferences… and Command palette reach the webview as `ando://menu`.
fn app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let info = app.package_info();
    let about = AboutMetadata { name: Some("Ando".into()), version: Some(info.version.to_string()), ..Default::default() };
    let ando = Submenu::with_items(
        app,
        "Ando",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Ando"), Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "preferences", "Preferences…", true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("Quit Ando"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[&MenuItem::with_id(app, "palette", "Command palette", true, Some("CmdOrCtrl+K"))?],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&ando, &edit, &view, &window])
}

/// Preferences… and Command palette: bring the window forward and tell the webview (`ando://menu`, the item id).
fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id != "preferences" && id != "palette" {
        return;
    }
    tray::show_main(app);
    if let Err(err) = app.emit("ando://menu", id) {
        eprintln!("ando: menu {id}: emit failed: {err}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(transport::Connections::default())
        .manage(editor::Watches::default())
        .menu(app_menu)
        .on_menu_event(on_menu)
        .setup(|app| {
            tray::build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            home::default_home,
            home::read_ready,
            home::read_text_file,
            home::platform,
            transport::probe,
            transport::connect,
            transport::send,
            transport::close,
            process::start_supervisor,
            editor::edit_in_editor,
            editor::stop_edit,
            tray::set_badge,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Ando desktop app");
}
