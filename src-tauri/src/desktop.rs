use crate::{
    media::{Media, MediaStore},
    native_error::{NativeError, NativeResult},
    native_io::{self, Cancellation},
};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Manager, ipc::Channel};
use tauri_plugin_opener::OpenerExt;

pub struct DesktopState {
    metadata_workers: Arc<tokio::sync::Semaphore>,
    pub backups: crate::archives::BackupHub,
    pub updates: crate::updates::Updates,
    pub store: Arc<MediaStore>,
    pub playback: Arc<crate::playback::Playback>,
    jobs: Arc<Mutex<HashMap<String, Cancellation>>>,
    cancelled: Mutex<VecDeque<String>>,
}

impl DesktopState {
    pub fn new(root: PathBuf) -> NativeResult<Self> {
        Ok(Self {
            metadata_workers: Arc::new(tokio::sync::Semaphore::new(2)),
            backups: crate::archives::BackupHub::default(),
            updates: crate::updates::Updates::default(),
            store: Arc::new(MediaStore::open(root)?),
            jobs: Arc::default(),
            cancelled: Mutex::default(),
            playback: Arc::default(),
        })
    }
    fn metadata_worker(&self) -> NativeResult<tokio::sync::OwnedSemaphorePermit> {
        self.metadata_workers.clone().try_acquire_owned().map_err(|_|NativeError::new("busy","Los archivos aún se están comprobando. Puedes seguir navegando y volver a abrir el álbum para reintentar."))
    }
    pub fn begin(&self, id: String) -> NativeResult<Job> {
        native_io::validate_id(&id)?;
        let mut jobs = self.jobs.lock().map_err(|_| {
            NativeError::new("busy", "Vuelve a abrir la aplicación para continuar.")
        })?;
        let mut cancelled = self
            .cancelled
            .lock()
            .map_err(|_| NativeError::cancelled())?;
        if let Some(index) = cancelled.iter().position(|value| value == &id) {
            cancelled.remove(index);
            return Err(NativeError::cancelled());
        }
        if !jobs.is_empty() {
            return Err(NativeError::new(
                "busy",
                "Hay otra operación en curso. Espera a que termine o cancélala.",
            ));
        }
        let cancel = Cancellation::default();
        jobs.insert(id.clone(), cancel.clone());
        Ok(Job {
            id,
            cancel,
            jobs: Arc::clone(&self.jobs),
        })
    }
    pub fn cancel(&self, id: String) -> NativeResult<()> {
        native_io::validate_id(&id)?;
        let jobs = self.jobs.lock().map_err(|_| NativeError::cancelled())?;
        if let Some(cancel) = jobs.get(&id) {
            cancel.cancel();
        } else {
            let mut cancelled = self
                .cancelled
                .lock()
                .map_err(|_| NativeError::cancelled())?;
            cancelled.push_back(id);
            if cancelled.len() > 64 {
                cancelled.pop_front();
            }
        }
        Ok(())
    }
    pub fn ensure_idle(&self) -> NativeResult<()> {
        if self
            .jobs
            .lock()
            .map_err(|_| NativeError::new("busy", "Vuelve a abrir la aplicación para continuar."))?
            .is_empty()
        {
            Ok(())
        } else {
            Err(NativeError::new(
                "busy",
                "Espera a que termine la operación actual.",
            ))
        }
    }
}

pub struct Job {
    pub id: String,
    pub cancel: Cancellation,
    jobs: Arc<Mutex<HashMap<String, Cancellation>>>,
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(&self.id);
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub completed_files: usize,
    pub total_files: usize,
    pub name: String,
}

pub struct Reporter {
    channel: Channel<Progress>,
    last: Option<Instant>,
}

impl Reporter {
    pub fn new(channel: Channel<Progress>) -> Self {
        Self {
            channel,
            last: None,
        }
    }
    pub fn send(&mut self, progress: Progress, force: bool) {
        if force
            || self
                .last
                .is_none_or(|last| last.elapsed() >= Duration::from_millis(100))
        {
            self.last = Some(Instant::now());
            let _ = self.channel.send(progress);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaView {
    pub id: String,
    pub scope: String,
    pub user_album_id: String,
    pub name: String,
    pub size: u64,
    pub mime: String,
    pub sha256: String,
    pub managed: bool,
    pub available: bool,
    pub track_id: Option<String>,
}

impl From<Media> for MediaView {
    fn from(row: Media) -> Self {
        let available = std::fs::metadata(&row.path).is_ok_and(|metadata| {
            metadata.is_file()
                && metadata.len() == row.size
                && crate::media::modified(&metadata).ok().as_ref() == Some(&row.modified)
        });
        Self {
            id: row.id,
            scope: row.scope,
            user_album_id: row.user_album_id,
            name: row.name,
            size: row.size,
            mime: row.mime,
            sha256: row.sha256,
            managed: row.managed,
            available,
            track_id: row.track_id,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub cancelled: bool,
    pub media: Vec<MediaView>,
}

#[tauri::command]
pub async fn desktop_list_media(
    state: tauri::State<'_, DesktopState>,
    scope: String,
    album_id: String,
) -> NativeResult<Vec<MediaView>> {
    let permit = state.metadata_worker()?;
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        Ok(store
            .list(&scope, &album_id)?
            .into_iter()
            .map(MediaView::from)
            .collect())
    })
    .await
    .map_err(|_| NativeError::new("internal", "No pudimos comprobar los archivos del álbum."))?
}

#[tauri::command]
pub async fn desktop_pick_media(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    scope: String,
    album_id: String,
    folder: bool,
    job_id: String,
    progress: Channel<Progress>,
) -> NativeResult<Selection> {
    native_io::validate_scope(&scope)?;
    native_io::validate_id(&album_id)?;
    let job = state.begin(job_id)?;
    let store = Arc::clone(&state.store);
    tauri::async_runtime::spawn_blocking(move || {
        let paths = if folder {
            let Some(folder) = crate::dialogs::folder(&app,"Carpeta de audio de este álbum","audio-folder")? else {
                return Ok(Selection { cancelled: true, media: store.list(&scope, &album_id)?.into_iter().map(MediaView::from).collect() });
            };
            let mut paths = Vec::new();
            for (index, entry) in std::fs::read_dir(folder)?.enumerate() {
                job.cancel.check()?;
                if index >= 10_000 { return Err(NativeError::new("limit", "Esa carpeta contiene demasiados elementos. Selecciona los archivos del álbum.")); }
                let entry = entry?;
                let path = entry.path();
                if entry.file_type()?.is_file() && path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ["wav", "mp3", "flac", "ogg", "opus", "webm", "m4a", "mp4", "aac"].contains(&ext.to_ascii_lowercase().as_str())) { paths.push(path); }
                if paths.len() > crate::media::MAX_ALBUM_LINKS { return Err(NativeError::new("limit", "Selecciona hasta 1.024 archivos de este álbum.")); }
            }
            paths
        } else {
            let Some(files) = crate::dialogs::files(&app,"Vincular audio a este álbum", &["wav", "mp3", "flac", "ogg", "opus", "webm", "m4a", "mp4", "aac"],"audio-files")? else {
                return Ok(Selection { cancelled: true, media: store.list(&scope, &album_id)?.into_iter().map(MediaView::from).collect() });
            };
            files
        };
        if paths.is_empty() { return Err(NativeError::new("empty", "No encontramos archivos de audio compatibles en esa carpeta.")); }
        let mut reporter = Reporter::new(progress);
        let rows = store.add_paths(&scope, &album_id, &paths, &job.cancel, |done, total, files, count, name| reporter.send(Progress { phase: "linking".into(), completed_bytes: done, total_bytes: total, completed_files: files, total_files: count, name: name.into() }, false))?;
        reporter.send(Progress { phase: "complete".into(), completed_bytes: 0, total_bytes: 0, completed_files: rows.len(), total_files: rows.len(), name: String::new() }, true);
        Ok(Selection { cancelled: false, media: rows.into_iter().map(MediaView::from).collect() })
    }).await.map_err(|_| NativeError::new("internal", "No pudimos completar la selección. Los archivos originales se conservan."))?
}

#[derive(Serialize)]
pub struct PlaybackSource {
    pub token: String,
}

#[tauri::command]
pub async fn desktop_play_media(
    _app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    scope: String,
    id: String,
) -> NativeResult<PlaybackSource> {
    let permit = state.metadata_worker()?;
    let store = state.store.clone();
    let playback = state.playback.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let media = store.playable(&scope, &id)?;
        Ok(PlaybackSource {
            token: playback.grant(media),
        })
    })
    .await
    .map_err(|_| NativeError::new("internal", "No pudimos comprobar el archivo de audio."))?
}

#[tauri::command]
pub fn desktop_release_media(state: tauri::State<'_, DesktopState>, token: String) {
    state.playback.release(&token);
}

#[tauri::command]
pub fn desktop_remove_media(
    state: tauri::State<'_, DesktopState>,
    scope: String,
    id: String,
) -> NativeResult<()> {
    state.ensure_idle()?;
    state.store.remove(&scope, &id)
}

#[tauri::command]
pub async fn desktop_relocate_media(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    scope: String,
    id: String,
    job_id: String,
    progress: Channel<Progress>,
) -> NativeResult<Selection> {
    let row = state.store.get(&scope, &id)?;
    let job = state.begin(job_id)?;
    let store = Arc::clone(&state.store);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = crate::dialogs::file(
            &app,
            "Volver a ubicar el archivo de audio",
            &[
                "wav", "mp3", "flac", "ogg", "opus", "webm", "m4a", "mp4", "aac",
            ],
            "audio-relocate",
        )?
        else {
            return Ok(Selection {
                cancelled: true,
                media: store
                    .list(&scope, &row.user_album_id)?
                    .into_iter()
                    .map(MediaView::from)
                    .collect(),
            });
        };
        let mut reporter = Reporter::new(progress);
        let rows = store.relocate(&scope, &id, &path, &job.cancel, |done, total, name| {
            reporter.send(
                Progress {
                    phase: "linking".into(),
                    completed_bytes: done,
                    total_bytes: total,
                    completed_files: 0,
                    total_files: 1,
                    name: name.into(),
                },
                false,
            )
        })?;
        Ok(Selection {
            cancelled: false,
            media: rows.into_iter().map(MediaView::from).collect(),
        })
    })
    .await
    .map_err(|_| {
        NativeError::new(
            "internal",
            "No pudimos actualizar la ubicación del archivo.",
        )
    })?
}

#[tauri::command]
pub fn desktop_reveal_media(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    scope: String,
    id: String,
) -> NativeResult<()> {
    let media = state.store.get(&scope, &id)?;
    app.opener().reveal_item_in_dir(media.path).map_err(|_| {
        NativeError::new(
            "missing",
            "No pudimos abrir su ubicación. Comprueba que la unidad esté conectada.",
        )
    })
}

#[tauri::command]
pub fn desktop_cancel_job(state: tauri::State<'_, DesktopState>, id: String) -> NativeResult<()> {
    state.cancel(id)
}

#[tauri::command]
pub async fn desktop_save_json(
    app: tauri::AppHandle,
    text: String,
    name: String,
) -> NativeResult<bool> {
    if text.len() as u64 > native_io::MAX_LIBRARY_BYTES
        || name.len() > 180
        || name.contains(['/', '\\', ':'])
        || !name.ends_with(".json")
    {
        return Err(NativeError::new(
            "limit",
            "El archivo no puede guardarse con ese nombre o tamaño.",
        ));
    }
    let _: serde_json::Value = serde_json::from_str(&text)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = crate::dialogs::save(
            &app,
            "Guardar archivo de Auditórium",
            &name,
            &["json"],
            "save-json",
        )?
        else {
            return Ok(false);
        };
        if !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            return Err(NativeError::new(
                "path",
                "Guarda este archivo con extensión .json.",
            ));
        }
        native_io::atomic_write(&path, text.as_bytes())?;
        Ok(true)
    })
    .await
    .map_err(|_| NativeError::new("internal", "No pudimos guardar el archivo."))?
}

#[tauri::command]
pub fn desktop_open_library_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
) -> NativeResult<()> {
    app.opener()
        .open_path(
            state.store.root.to_string_lossy().into_owned(),
            None::<&str>,
        )
        .map_err(|_| {
            NativeError::new(
                "permission",
                "No pudimos abrir la carpeta de la biblioteca.",
            )
        })
}

#[tauri::command]
pub fn desktop_close(app: tauri::AppHandle) -> NativeResult<()> {
    app.get_webview_window("main")
        .ok_or_else(|| NativeError::new("window", "La ventana ya está cerrada."))?
        .destroy()
        .map_err(|_| NativeError::new("window", "No pudimos cerrar la ventana."))
}

#[tauri::command]
pub fn desktop_open_external(app: tauri::AppHandle, url: String) -> NativeResult<()> {
    let parsed =
        tauri::Url::parse(&url).map_err(|_| NativeError::new("url", "El enlace no es válido."))?;
    if !["http", "https", "mailto"].contains(&parsed.scheme()) {
        return Err(NativeError::new(
            "url",
            "Ese tipo de enlace no se abre desde la aplicación.",
        ));
    }
    app.opener()
        .open_url(parsed.to_string(), None::<&str>)
        .map_err(|_| NativeError::new("url", "No pudimos abrir el enlace en el navegador."))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_one_long_job_runs_and_drop_releases_it() {
        let root = tempfile::tempdir().unwrap();
        let state = DesktopState::new(root.path().into()).unwrap();
        let first = state.begin(uuid::Uuid::new_v4().to_string()).unwrap();
        assert!(state.begin(uuid::Uuid::new_v4().to_string()).is_err());
        assert!(state.ensure_idle().is_err());
        drop(first);
        assert!(state.ensure_idle().is_ok());
        assert!(state.begin(uuid::Uuid::new_v4().to_string()).is_ok());
    }
    #[test]
    fn availability_checks_are_bounded_and_do_not_queue_unlimited_workers() {
        let root = tempfile::tempdir().unwrap();
        let state = DesktopState::new(root.path().into()).unwrap();
        let first = state.metadata_worker().unwrap();
        let second = state.metadata_worker().unwrap();
        assert!(state.metadata_worker().is_err());
        drop(first);
        assert!(state.metadata_worker().is_ok());
        drop(second);
    }
    #[test]
    fn cancellation_before_dispatch_is_retained_and_network_waits_are_interruptible() {
        let root = tempfile::tempdir().unwrap();
        let state = DesktopState::new(root.path().into()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        state.cancel(id.clone()).unwrap();
        assert_eq!(state.begin(id).err().unwrap().code, "cancelled");
        assert!(state.ensure_idle().is_ok());
        let cancel = Cancellation::default();
        let stop = cancel.clone();
        let worker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            stop.cancel()
        });
        let started = Instant::now();
        let result = tauri::async_runtime::block_on(native_io::cancellable(
            std::future::pending::<()>(),
            &cancel,
        ));
        worker.join().unwrap();
        assert_eq!(result.err().unwrap().code, "cancelled");
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
