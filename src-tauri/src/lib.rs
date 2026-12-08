use serde::Serialize;
use tauri::Manager;

pub mod archives;
pub mod desktop;
pub mod dialogs;
pub mod media;
pub mod native_error;
pub mod native_io;
pub mod partial_files;
pub mod playback;
pub mod updates;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    version: String,
    platform: &'static str,
    architecture: &'static str,
    data_location: String,
    media_error: Option<String>,
}

#[tauri::command]
fn desktop_info(
    app: tauri::AppHandle,
    state: tauri::State<'_, desktop::DesktopState>,
) -> DesktopInfo {
    DesktopInfo {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS,
        architecture: std::env::consts::ARCH,
        data_location: state.store.root.to_string_lossy().into_owned(),
        media_error: state.store.read().err().map(|error| error.message),
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .register_asynchronous_uri_scheme_protocol(
            "auditorium-media",
            |context, request, responder| {
                let playback = std::sync::Arc::clone(
                    &context
                        .app_handle()
                        .state::<desktop::DesktopState>()
                        .playback,
                );
                if let Some(slot) = playback.try_reader() {
                    tauri::async_runtime::spawn_blocking(move || {
                        responder.respond(playback.serve(request));
                        drop(slot);
                    });
                } else {
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(429)
                            .body(Vec::<u8>::new())
                            .expect("valid status"),
                    );
                }
            },
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let profile = data.join("webview");
            std::fs::create_dir_all(&profile)?;
            app.manage(desktop::DesktopState::new(data)?);
            let window =
                tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                    .data_directory(profile);
            // Elevated CI hosts ignore WEBVIEW2_* overrides. Pass QA settings through
            // the supported API, without changing machine policy or public builds.
            #[cfg(feature = "test-support")]
            let window = if app.config().identifier.contains(".qa.") {
                let window = if let Ok(path) = std::env::var("AUDITORIUM_QA_PROFILE") {
                    let path = std::path::PathBuf::from(path);
                    if !path.is_absolute() {
                        return Err("La carpeta de pruebas debe ser absoluta.".into());
                    }
                    window.data_directory(path)
                } else {
                    window
                };
                window.additional_browser_args(
                    "--remote-debugging-port=5351 --remote-debugging-address=127.0.0.1",
                )
            } else {
                window
            };
            window.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            updates::desktop_update_check,
            updates::desktop_update_discard,
            updates::desktop_update_download,
            updates::desktop_update_install,
            archives::desktop_backup_start,
            archives::desktop_backup_chunk,
            archives::desktop_backup_finish,
            archives::desktop_backup_discard,
            archives::desktop_backup_inspect,
            archives::desktop_backup_extract,
            archives::desktop_restore_pending,
            archives::desktop_restore_commit,
            archives::desktop_cover_list,
            archives::desktop_cover_read,
            desktop::desktop_list_media,
            desktop::desktop_pick_media,
            desktop::desktop_play_media,
            desktop::desktop_release_media,
            desktop::desktop_remove_media,
            desktop::desktop_relocate_media,
            desktop::desktop_reveal_media,
            desktop::desktop_cancel_job,
            desktop::desktop_save_json,
            desktop::desktop_open_library_folder,
            desktop::desktop_close,
            desktop::desktop_open_external,
        ])
        .run(tauri::generate_context!())
        .expect("No pudimos iniciar Auditórium. La biblioteca guardada se conserva.");
}
