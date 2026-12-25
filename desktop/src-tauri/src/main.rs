mod capture;
#[cfg(test)]
mod golden;
mod index;
mod inference;
mod media;
mod model;
mod worker;
use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

pub type Res<T> = Result<T, String>;

fn main() {
    // The search worker is this binary. Branch before Tauri or AppKit starts.
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == inference::WORKER_FLAG) {
        let ok = args.next().is_some_and(|file| worker::run(file.as_ref()).is_ok());
        std::process::exit(if ok { 0 } else { 1 });
    }
    // So is the capture helper, which keeps macOS permissions on the app itself.
    if std::env::args().nth(1).is_some_and(|arg| arg == capture::HELPER_FLAG) {
        std::process::exit(capture::helper(&std::env::args().skip(2).collect::<Vec<_>>()));
    }
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![inference::local_inference, capture::get_pending_capture, capture::finish_capture])
        .setup(|app| {
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Atelier Pilot — Cloud library")
                .inner_size(1440., 960.)
                .min_inner_size(720., 500.)
                .disable_drag_drop_handler()
                // A reload (sign-out, account change) forgets the account until the renderer polls again.
                .on_page_load(|window, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) { capture::unbind(&window); }
                })
                // Captures arrive while another app covers this window, and must still be saved.
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
                .on_navigation(|url| url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                .on_new_window(|_, _| NewWindowResponse::Deny);
            #[cfg(feature = "smoke")]
            let builder = smoke(builder);
            let _window = builder.build()?;
            capture::setup(app)?;
            #[cfg(feature = "smoke")]
            {
                // No Dock icon and no focus stealing: the Mac stays usable while the smoke runs.
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                keep_rendering(&_window)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Unable to start Atelier Pilot");
}

/// WebKit stops animation frames and throttles timers in a covered window, which stalls the board
/// zoom and times the smoke out. Turn occlusion detection off, in smoke builds only.
#[cfg(feature = "smoke")]
fn keep_rendering<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    use objc2::{msg_send, runtime::{AnyObject, Bool}, sel};
    window.with_webview(|webview| unsafe {
        let view = webview.inner() as *mut AnyObject;
        // Private WebKit setter, so it must never ship. Skipped if a future WebKit drops it.
        let setter = sel!(_setWindowOcclusionDetectionEnabled:);
        let responds: Bool = msg_send![view, respondsToSelector: setter];
        if responds.as_bool() {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::NO];
            // WebKit only re-reads visibility on a view change.
            let _: () = msg_send![view, setHidden: Bool::YES];
            let _: () = msg_send![view, setHidden: Bool::NO];
        }
    })
}

/// Smoke runs use their own WebKit data store, so they never read or clear a real session.
#[cfg(feature = "smoke")]
fn smoke<'a, R: tauri::Runtime, M: tauri::Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    let config: serde_json::Value = std::env::var("ATELIER_SMOKE").ok()
        .and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_else(|| serde_json::json!({}));
    let store: [u8; 16] = serde_json::from_value(config["store"].clone()).unwrap_or([0x5a; 16]);
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(300));
        println!("pilot-failed:watchdog");
        std::process::exit(2);
    });
    builder
        .profile_identifier(store)
        .focused(false)
        .initialization_script(format!("window.__SMOKE__={config};\n{}", include_str!("smoke.js")))
        .on_document_title_changed(|window, title| { use tauri::Manager;
            // `pilot-step:` lines say where a hung run stopped.
            if title.starts_with("pilot-") { println!("{title}"); }
            if title.starts_with("pilot-ready") || title.starts_with("pilot-failed") {
                window.app_handle().exit(if title.starts_with("pilot-ready") { 0 } else { 1 });
            }
        })
}
