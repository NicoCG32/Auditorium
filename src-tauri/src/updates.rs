use crate::{
    desktop::{DesktopState, Progress, Reporter},
    native_error::{NativeError, NativeResult},
    native_io,
};
use serde::Serialize;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::ipc::Channel;
use tauri_plugin_updater::{Update, UpdaterExt};

const MAX_INSTALLER: usize = 64 * 1024 * 1024;
#[derive(Default)]
pub struct Updates {
    selected: Mutex<Option<Update>>,
    ready: Mutex<Option<(Update, Arc<Vec<u8>>)>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    version: String,
    notes: Option<String>,
}
fn failure() -> NativeError {
    NativeError::new(
        "update",
        "No pudimos comprobar o descargar la actualización. Tu versión y tu biblioteca se conservan; vuelve a intentarlo.",
    )
}
#[tauri::command]
pub fn desktop_update_discard(state: tauri::State<'_, DesktopState>) -> NativeResult<()> {
    *state.updates.ready.lock().map_err(|_| failure())? = None;
    *state.updates.selected.lock().map_err(|_| failure())? = None;
    Ok(())
}
fn allowed(app: &tauri::AppHandle, url: &reqwest::Url) -> bool {
    (url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url
            .path()
            .starts_with("/NicoCG32/Auditorium/releases/download/desktop-v"))
        || (cfg!(feature = "test-support")
            && app.config().identifier.contains(".qa.")
            && url.scheme() == "http"
            && [Some("127.0.0.1"), Some("localhost")].contains(&url.host_str()))
}
#[tauri::command]
pub async fn desktop_update_check(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    job_id: String,
) -> NativeResult<Option<UpdateView>> {
    if cfg!(debug_assertions) {
        return Err(NativeError::new(
            "development",
            "Las actualizaciones se instalan desde la versión distribuida de Auditórium.",
        ));
    }
    let job = state.begin(job_id)?;
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| failure())?;
    let update = native_io::cancellable(updater.check(), &job.cancel)
        .await?
        .map_err(|_| failure())?;
    job.cancel.check()?;
    if update
        .as_ref()
        .is_some_and(|u| !allowed(&app, &u.download_url))
    {
        return Err(failure());
    }
    let view = update.as_ref().map(|u| UpdateView {
        version: u.version.clone(),
        notes: u.body.clone(),
    });
    *state.updates.selected.lock().map_err(|_| failure())? = update;
    *state.updates.ready.lock().map_err(|_| failure())? = None;
    Ok(view)
}
#[tauri::command]
pub async fn desktop_update_download(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    job_id: String,
    progress: Channel<Progress>,
) -> NativeResult<()> {
    let job = state.begin(job_id)?;
    let update = state
        .updates
        .selected
        .lock()
        .map_err(|_| failure())?
        .clone()
        .ok_or_else(failure)?;
    if !allowed(&app, &update.download_url) {
        return Err(failure());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .connect_timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| failure())?;
    let mut response =
        native_io::cancellable(client.get(update.download_url.clone()).send(), &job.cancel)
            .await?
            .map_err(|_| failure())?
            .error_for_status()
            .map_err(|_| failure())?;
    let size = response.content_length();
    if size.is_some_and(|n| n > MAX_INSTALLER as u64) {
        return Err(failure());
    }
    let mut bytes = Vec::new();
    let mut reporter = Reporter::new(progress);
    loop {
        job.cancel.check()?;
        // Dropping chunk() on timeout does not discard bytes; check cancellation while waiting for network.
        let chunk = match tokio::time::timeout(Duration::from_millis(100), response.chunk()).await {
            Ok(result) => result.map_err(|_| failure())?,
            Err(_) => continue,
        };
        let Some(chunk) = chunk else { break };
        if bytes.len() + chunk.len() > MAX_INSTALLER {
            return Err(failure());
        }
        bytes.extend_from_slice(&chunk);
        reporter.send(
            Progress {
                phase: "Descargando actualización".into(),
                completed_bytes: bytes.len() as u64,
                total_bytes: size.unwrap_or(0),
                completed_files: 0,
                total_files: 1,
                name: update.version.clone(),
            },
            false,
        );
    }
    job.cancel.check()?;
    if size.is_some_and(|n| n != bytes.len() as u64) {
        return Err(failure());
    }
    update.verify(&bytes).map_err(|_| {
        NativeError::new(
            "signature",
            "La actualización no pasó la verificación de firma. No se instaló nada.",
        )
    })?;
    *state.updates.ready.lock().map_err(|_| failure())? = Some((update, Arc::new(bytes)));
    Ok(())
}
#[tauri::command]
pub async fn desktop_update_install(
    state: tauri::State<'_, DesktopState>,
    library: String,
    design: String,
    job_id: String,
) -> NativeResult<()> {
    let job = state.begin(job_id)?;
    let store = state.store.clone();
    if store.root.join("restore-journal.json").exists() {
        return Err(NativeError::new(
            "pending",
            "Completa la restauración pendiente antes de actualizar.",
        ));
    }
    if library.len() as u64 > native_io::MAX_LIBRARY_BYTES
        || design.len() as u64 > native_io::MAX_DESIGN_BYTES
    {
        return Err(failure());
    }
    let _: serde_json::Value = serde_json::from_str(&library)?;
    let _: serde_json::Value = serde_json::from_str(&design)?;
    let ready = state
        .updates
        .ready
        .lock()
        .map_err(|_| failure())?
        .as_ref()
        .cloned()
        .ok_or_else(failure)?;
    tauri::async_runtime::spawn_blocking(move || {
        job.cancel.check()?;
        // A recovery point keeps metadata/design/references; originals and WebView2 profile stay in place.
        let parent = store.root.join("recovery");
        std::fs::create_dir_all(&parent)?;
        let temp = tempfile::Builder::new()
            .prefix(".checkpoint-")
            .tempdir_in(&parent)?;
        native_io::atomic_write(&temp.path().join("library.json"), library.as_bytes())?;
        native_io::atomic_write(&temp.path().join("design.json"), design.as_bytes())?;
        native_io::atomic_write(
            &temp.path().join("linked-files.json"),
            &serde_json::to_vec(&store.read()?)?,
        )?;
        let checkpoint_id=uuid::Uuid::new_v4().to_string();
        native_io::atomic_write(&temp.path().join("checkpoint.json"),&serde_json::to_vec(&serde_json::json!({"format":"auditorium-update-checkpoint","version":1,"id":checkpoint_id,"targetVersion":ready.0.version,"createdAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_|failure())?.as_secs()}))?)?;
        let target = parent.join(format!(
            "before-{}-{}",
            ready.0.version,
            checkpoint_id
        ));
        std::fs::rename(temp.path(), &target)?;
        let _ = temp.keep();
        retain_checkpoints(&parent)?;
        ready.0.install(ready.1.as_ref()).map_err(|_| failure())?;
        Ok(())
    })
    .await
    .map_err(|_| failure())?
}

/// Remove only our marked, complete leaf directories; never follow links or delete extra user files.
fn retain_checkpoints(parent: &std::path::Path) -> NativeResult<()> {
    let mut owned = vec![];
    let expected = std::collections::HashSet::from([
        "library.json".to_string(),
        "design.json".into(),
        "linked-files.json".into(),
        "checkpoint.json".into(),
    ]);
    for entry in std::fs::read_dir(parent)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if !entry.file_type()?.is_dir()
            || entry.file_type()?.is_symlink()
            || !name.starts_with("before-")
        {
            continue;
        }
        let Ok(bytes) = native_io::read_small(&path.join("checkpoint.json"), 16 * 1024) else {
            continue;
        };
        let Ok(marker) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
            continue;
        };
        let Some(id) = marker["id"].as_str() else {
            continue;
        };
        if marker["format"] != "auditorium-update-checkpoint"
            || marker["version"] != 1
            || uuid::Uuid::parse_str(id).is_err()
            || !name.ends_with(id)
        {
            continue;
        }
        let mut names = std::collections::HashSet::new();
        let mut safe = true;
        for child in std::fs::read_dir(&path)? {
            let child = child?;
            let kind = child.file_type()?;
            if !kind.is_file() || kind.is_symlink() {
                safe = false;
                break;
            }
            names.insert(child.file_name().to_string_lossy().into_owned());
        }
        if safe && names == expected {
            owned.push((marker["createdAt"].as_u64().unwrap_or(0), path));
        }
    }
    owned.sort_by_key(|(time, _)| *time);
    let remove = owned.len().saturating_sub(3);
    for (_, path) in owned.into_iter().take(remove) {
        for name in &expected {
            std::fs::remove_file(path.join(name))?;
        }
        std::fs::remove_dir(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checkpoint_retention_keeps_three_and_preserves_unmarked_or_extra_files() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = vec![];
        for i in 0..5 {
            let id = uuid::Uuid::new_v4().to_string();
            let path = root.path().join(format!("before-beta-{id}"));
            std::fs::create_dir(&path).unwrap();
            for name in ["library.json", "design.json", "linked-files.json"] {
                std::fs::write(path.join(name), b"{}").unwrap();
            }
            std::fs::write(path.join("checkpoint.json"),serde_json::to_vec(&serde_json::json!({"format":"auditorium-update-checkpoint","version":1,"id":id,"createdAt":i})).unwrap()).unwrap();
            paths.push(path);
        }
        let foreign = root.path().join("before-personal");
        std::fs::create_dir(&foreign).unwrap();
        std::fs::write(foreign.join("notes.txt"), b"preserve").unwrap();
        std::fs::write(paths[0].join("notes.txt"), b"preserve").unwrap();
        retain_checkpoints(root.path()).unwrap();
        assert!(paths[0].exists());
        assert!(!paths[1].exists());
        for path in &paths[2..] {
            assert!(path.exists());
        }
        assert_eq!(
            std::fs::read(foreign.join("notes.txt")).unwrap(),
            b"preserve"
        );
    }
}
