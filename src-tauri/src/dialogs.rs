use crate::native_error::{NativeError, NativeResult};
use std::path::PathBuf;
use tauri_plugin_dialog::DialogExt;

fn local(path: tauri_plugin_dialog::FilePath) -> NativeResult<PathBuf> {
    path.into_path()
        .map_err(|_| NativeError::new("path", "Selecciona archivos o carpetas de este equipo."))
}
pub fn restore_commit_fault(app: &tauri::AppHandle) -> NativeResult<()> {
    #[cfg(feature = "test-support")]
    if app.config().identifier.contains(".qa.")
        && let Ok(path) = std::env::var("AUDITORIUM_QA_DIALOGS")
        && PathBuf::from(format!("{path}.pause-restore")).is_file()
    {
        return Err(NativeError::new(
            "qa",
            "Interrupción ficticia antes del registro de archivos.",
        ));
    }
    let _ = app;
    Ok(())
}
// Only separately identified QA builds can replace the picker. Never compiled into the public installer.
fn queued(app: &tauri::AppHandle, kind: &str) -> NativeResult<Option<Option<Vec<PathBuf>>>> {
    #[cfg(feature = "test-support")]
    if app.config().identifier.contains(".qa.")
        && let Ok(path) = std::env::var("AUDITORIUM_QA_DIALOGS")
    {
        let path = PathBuf::from(path);
        let mut queue: Vec<serde_json::Value> =
            serde_json::from_slice(&crate::native_io::read_small(&path, 1024 * 1024)?)?;
        if queue.is_empty() || queue[0]["kind"] != kind {
            return Err(NativeError::new(
                "qa",
                "Falta una selección de prueba del tipo esperado.",
            ));
        }
        let item = queue.remove(0);
        crate::native_io::atomic_write(&path, &serde_json::to_vec(&queue)?)?;
        if item["paths"].is_null() {
            return Ok(Some(None));
        }
        let paths: Vec<PathBuf> = serde_json::from_value(item["paths"].clone())?;
        if paths.iter().any(|p| !p.is_absolute()) {
            return Err(NativeError::new(
                "qa",
                "La selección de prueba debe ser absoluta.",
            ));
        }
        return Ok(Some(Some(paths)));
    }
    let _ = (app, kind);
    Ok(None)
}
pub fn files(
    app: &tauri::AppHandle,
    title: &str,
    ext: &[&str],
    kind: &str,
) -> NativeResult<Option<Vec<PathBuf>>> {
    if let Some(value) = queued(app, kind)? {
        return Ok(value);
    }
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("Audio", ext)
        .blocking_pick_files()
        .map(|paths| paths.into_iter().map(local).collect())
        .transpose()
}
pub fn file(
    app: &tauri::AppHandle,
    title: &str,
    ext: &[&str],
    kind: &str,
) -> NativeResult<Option<PathBuf>> {
    if let Some(value) = queued(app, kind)? {
        return Ok(value.and_then(|v| v.into_iter().next()));
    }
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("Auditórium", ext)
        .blocking_pick_file()
        .map(local)
        .transpose()
}
pub fn folder(app: &tauri::AppHandle, title: &str, kind: &str) -> NativeResult<Option<PathBuf>> {
    if let Some(value) = queued(app, kind)? {
        return Ok(value.and_then(|v| v.into_iter().next()));
    }
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder()
        .map(local)
        .transpose()
}
pub fn save(
    app: &tauri::AppHandle,
    title: &str,
    name: &str,
    ext: &[&str],
    kind: &str,
) -> NativeResult<Option<PathBuf>> {
    if let Some(value) = queued(app, kind)? {
        return Ok(value.and_then(|v| v.into_iter().next()));
    }
    app.dialog()
        .file()
        .set_title(title)
        .set_file_name(name)
        .add_filter("Auditórium", ext)
        .blocking_save_file()
        .map(local)
        .transpose()
}
