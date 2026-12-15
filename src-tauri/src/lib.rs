use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalPosition, Manager, RunEvent,
};

// Shows the window above everything else, on the desktop (Space) the user is
// on now. Raising its level for a moment puts it on top even when macOS
// declines to activate a menu bar only app.
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let pinned = window.is_always_on_top().unwrap_or(false);
        apply_space_behavior(&window, pinned);
        let _ = window.show();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        let _ = window.set_always_on_top(pinned);
        // Lets the frontend catch up on anything it held back while hidden
        let _ = app.emit("window-shown", ());
    }
}

// Hides the window and tells the frontend, which treats it like the ✕
fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
            let _ = app.emit("window-hidden", ());
        }
    }
}

// Menu bar icon click, like a popover:
// - open on this desktop: close it
// - closed, or open on another desktop: open it here (never switch desktops)
fn toggle_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    if window.is_visible().unwrap_or(false) && is_on_active_space(&window) {
        hide_main_window(app);
    } else {
        show_main_window(app);
    }
}

// Normally the window moves to whichever desktop it's opened on, instead of
// macOS switching back to the desktop it was last on. Pinned (Always on Top),
// it floats over every desktop, so it's there wherever you go.
fn apply_space_behavior(window: &tauri::WebviewWindow, pinned: bool) {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
        let Ok(ptr) = window.ns_window() else { return };
        let ns_window = unsafe { &*(ptr as *const NSWindow) };
        let space = if pinned {
            NSWindowCollectionBehavior::CanJoinAllSpaces
        } else {
            NSWindowCollectionBehavior::MoveToActiveSpace
        };
        // Keep any other flags, but only ever one of the two Space behaviors
        let others = ns_window.collectionBehavior()
            & !(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::MoveToActiveSpace);
        ns_window.setCollectionBehavior(others | space);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, pinned);
}

fn is_on_active_space(window: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSWindow;
        let Ok(ptr) = window.ns_window() else { return true };
        let ns_window = unsafe { &*(ptr as *const NSWindow) };
        ns_window.isOnActiveSpace()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        true
    }
}

// Unpinned, the window closes like a popover once you're done with it: when you
// click into another app or switch desktops. Pinned (Always on Top), it stays.
fn hide_if_unpinned(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if !window.is_always_on_top().unwrap_or(false) {
            hide_main_window(app);
        }
    }
}

// The window lost focus. That also happens for Fermata's own dialogs and menus,
// so wait a moment and only close if another app has really taken over.
fn hide_after_focus_loss(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let focused = handle
                .get_webview_window("main")
                .and_then(|w| w.is_focused().ok())
                .unwrap_or(false);
            if !focused && !app_is_active() {
                hide_if_unpinned(&handle);
            }
        });
    });
}

fn app_is_active() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSApplication;
        let Some(mtm) = MainThreadMarker::new() else { return true };
        NSApplication::sharedApplication(mtm).isActive()
    }
    #[cfg(not(target_os = "macos"))]
    false
}

// Switching desktops closes the unpinned window, so it never sits forgotten on
// another desktop
#[cfg(target_os = "macos")]
fn watch_space_changes(app: &AppHandle) {
    use block2::RcBlock;
    use objc2_app_kit::{NSWorkspace, NSWorkspaceActiveSpaceDidChangeNotification};
    use objc2_foundation::NSNotification;
    use std::ptr::NonNull;

    let handle = app.clone();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| {
        hide_if_unpinned(&handle);
    });
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceActiveSpaceDidChangeNotification),
            None,
            None,
            &block,
        )
    };
    // Observes for the life of the app
    std::mem::forget(observer);
}

#[tauri::command]
fn update_tray_text(app: tauri::AppHandle, text: String, negative: bool) {
    if let Some(tray) = app.tray_by_id("fermata-tray") {
        let _ = tray.set_title(Some(text));
        #[cfg(target_os = "macos")]
        if negative {
            color_tray_title_red(&tray);
        }
    }
}

// Tauri only sets plain titles, so for a negative balance this swaps in a red
// title on the underlying status item, keeping the menu bar's own font.
// set_title above replaces it with plain text again on the next update.
#[cfg(target_os = "macos")]
fn color_tray_title_red(tray: &TrayIcon) {
    let _ = tray.with_inner_tray_icon(|inner| {
        use objc2::{runtime::AnyObject, AnyThread, MainThreadMarker};
        use objc2_app_kit::{NSColor, NSFontAttributeName, NSForegroundColorAttributeName};
        use objc2_foundation::{NSAttributedString, NSDictionary, NSString};

        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(button) = inner.ns_status_item().and_then(|item| item.button(mtm)) else { return };

        let color = NSColor::systemRedColor();
        let mut keys: Vec<&NSString> = vec![unsafe { NSForegroundColorAttributeName }];
        let mut values: Vec<&AnyObject> = vec![color.as_ref()];
        let font = button.font();
        if let Some(font) = &font {
            keys.push(unsafe { NSFontAttributeName });
            values.push(font.as_ref());
        }
        let attributes = NSDictionary::from_slices(&keys, &values);
        let title = unsafe {
            NSAttributedString::initWithString_attributes(NSAttributedString::alloc(), &button.title(), Some(&attributes))
        };
        button.setAttributedTitle(&title);
    });
}

// Menu bar images for each rest stage on the way to a long break.
// All are black on transparent so macOS can tint them as template images.
fn tray_image_bytes(stage: &str) -> &'static [u8] {
    match stage {
        "quarter" => include_bytes!("../icons/tray-quarter.png"),
        "half" => include_bytes!("../icons/tray-half.png"),
        "whole" => include_bytes!("../icons/tray-whole.png"),
        _ => include_bytes!("../icons/tray.png"),
    }
}

#[tauri::command]
fn set_tray_icon(app: tauri::AppHandle, stage: String) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id("fermata-tray") {
        tray.set_icon(Some(Image::from_bytes(tray_image_bytes(&stage))?))?;
        // Replacing the image clears the template flag
        tray.set_icon_as_template(true)?;
    }
    Ok(())
}

// Paused: the whole menu bar item (icon and text) fades to 40%
#[tauri::command]
fn set_tray_dimmed(app: tauri::AppHandle, dimmed: bool) {
    #[cfg(target_os = "macos")]
    if let Some(tray) = app.tray_by_id("fermata-tray") {
        let _ = tray.with_inner_tray_icon(move |inner| {
            use objc2::MainThreadMarker;
            let Some(mtm) = MainThreadMarker::new() else { return };
            if let Some(button) = inner.ns_status_item().and_then(|item| item.button(mtm)) {
                button.setAlphaValue(if dimmed { 0.4 } else { 1.0 });
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, dimmed);
}

#[tauri::command]
fn set_always_on_top(app: tauri::AppHandle, enabled: bool) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.set_always_on_top(enabled)?;
        apply_space_behavior(&window, enabled);
    }
    Ok(())
}

#[tauri::command]
fn bring_to_front(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn hide_window(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

// Native popup menu for the three dots button. Clicks are handled in
// the builder's on_menu_event, not here.
#[tauri::command]
fn show_menu(window: tauri::Window, x: f64, y: f64) -> tauri::Result<()> {
    let menu = Menu::with_items(
        &window,
        &[
            // Accelerators here only label the shortcuts; the keys themselves
            // are handled by the frontend's keydown listener
            &MenuItem::with_id(&window, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &MenuItem::with_id(&window, "how-it-works", "How It Works", true, None::<&str>)?,
            &MenuItem::with_id(&window, "updates", "Check for Updates…", true, None::<&str>)?,
            &PredefinedMenuItem::separator(&window)?,
            &MenuItem::with_id(&window, "discard-session", "Discard Session…", true, None::<&str>)?,
            &PredefinedMenuItem::separator(&window)?,
            &MenuItem::with_id(&window, "quit", "Quit Fermata", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    window.popup_menu_at(&menu, LogicalPosition::new(x, y))
}

// Manually trigger the OS native drag
#[tauri::command]
fn start_drag(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.start_dragging();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![update_tray_text, set_tray_icon, set_tray_dimmed, set_always_on_top, bring_to_front, hide_window, show_menu, quit_app, start_drag])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(false) = event {
                if window.label() == "main" {
                    hide_after_focus_loss(window.app_handle());
                }
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "settings" => {
                let _ = app.emit("open-settings", ());
            }
            "how-it-works" => {
                let _ = app.emit("open-how-it-works", ());
            }
            "updates" => {
                let _ = app.emit("check-updates", ());
            }
            "discard-session" => {
                let _ = app.emit("discard-session", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;

            // Run as a menu bar only app (no Dock icon), like LSUIElement
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // As a template image macOS tints it to match the menu bar in light and dark mode
            let tray_icon = Image::from_bytes(tray_image_bytes("fermata"))?;

            // Right-click menu; its "quit" item is handled in on_menu_event
            let tray_menu = Menu::with_items(
                app,
                &[&MenuItem::with_id(app, "quit", "Quit Fermata", true, None::<&str>)?],
            )?;

            TrayIconBuilder::with_id("fermata-tray")
                .title("Fermata")
                .icon(tray_icon)
                .icon_as_template(true)
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    // Left click opens or closes the window; right click opens the menu
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            #[cfg(target_os = "macos")]
            watch_space_changes(app.handle());

            Ok(())
        })
        // Swap .run() for .build().run() to intercept lifecycle events
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| match event {
            RunEvent::Ready => show_main_window(app),
            // Opening the app again while it's already running in the menu bar
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_main_window(app),
            // Prevent the app from dying when the window is hidden.
            // Only app.exit() (menu Quit or Cmd+Q) carries an exit code, so it gets through.
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            _ => {}
        });
}