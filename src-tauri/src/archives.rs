//! Portable backups: bounded I/O, no source paths in the archive, atomic output.
use crate::{
    desktop::{DesktopState, Job, Progress, Reporter},
    media::{self, ImportedCover, Media, MediaStore},
    native_error::{NativeError, NativeResult},
    native_io,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const MAX_ASSETS: usize = 25_128;
const MAX_ARCHIVE: u64 = native_io::MAX_NATIVE_FILE_BYTES;

fn invalid() -> NativeError {
    NativeError::new(
        "archive",
        "El respaldo está incompleto o no es compatible. No se cambió tu colección.",
    )
}
fn integrity() -> NativeError {
    NativeError::new(
        "integrity",
        "Un archivo del respaldo está dañado o cambió durante la copia.",
    )
}
fn hash_valid(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn string<'a>(v: &'a Value, key: &str) -> NativeResult<&'a str> {
    v[key].as_str().ok_or_else(invalid)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    pub kind: String,
    pub path: String,
    pub metadata: Value,
}
impl Asset {
    fn id(&self) -> NativeResult<&str> {
        string(
            &self.metadata,
            if self.kind == "cover" {
                "albumId"
            } else {
                "id"
            },
        )
    }
    fn size(&self) -> NativeResult<u64> {
        self.metadata["size"].as_u64().ok_or_else(invalid)
    }
    fn hash(&self) -> NativeResult<&str> {
        string(&self.metadata, "sha256")
    }
    fn generated(kind: &str, metadata: Value) -> NativeResult<Self> {
        let mut asset = Self {
            kind: kind.into(),
            path: String::new(),
            metadata,
        };
        let id = asset.id()?;
        native_io::validate_id(id)?;
        asset.path = format!(
            "{kind}/{id}.{}",
            if kind == "cover" { "jpg" } else { "bin" }
        );
        Ok(asset)
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    format: String,
    version: u32,
    scope: String,
    library_sha256: String,
    design_sha256: Option<String>,
    pub assets: Vec<Asset>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Inspection {
    pub id: String,
    pub name: String,
    pub library: String,
    pub design: Option<String>,
    pub assets: Vec<Asset>,
    pub total_bytes: u64,
}
#[derive(Clone)]
struct Selected {
    view: Inspection,
    path: PathBuf,
    manifest: Manifest,
}
struct Writing {
    asset: Asset,
    bytes: u64,
    hash: Sha256,
}
pub struct Export {
    id: String,
    zip: ZipWriter<tempfile::NamedTempFile>,
    destination: PathBuf,
    manifest: Manifest,
    sources: Vec<(Asset, PathBuf)>,
    next: usize,
    uploaded: usize,
    writing: Option<Writing>,
    _partial: crate::partial_files::PartialFile,
    job: Job,
}
#[derive(Default)]
pub struct BackupHub {
    export: Mutex<Option<Export>>,
    selected: Mutex<Option<Selected>>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Recovery {
    version: u32,
    pub id: String,
    pub library: String,
    pub design: Option<String>,
    pub expected: Value,
    pub repository_name: String,
    scope: String,
    directory: PathBuf,
    assets: Vec<Asset>,
    modified: std::collections::HashMap<String, String>,
}

fn scope_of(library: &str) -> NativeResult<(Value, String)> {
    if library.len() as u64 > native_io::MAX_LIBRARY_BYTES {
        return Err(invalid());
    }
    let v: Value = serde_json::from_str(library)?;
    if v["format"] != "auditorium-backup" {
        return Err(invalid());
    }
    let identity = &v["data"]["identity"];
    let scope = format!(
        "{}:{}",
        string(identity, "userId")?,
        string(identity, "createdAt")?
    );
    native_io::validate_scope(&scope)?;
    Ok((v, scope))
}
fn validate(manifest: &Manifest, library: &str, design: Option<&str>) -> NativeResult<()> {
    let (data, scope) = scope_of(library)?;
    if manifest.format != "auditorium-desktop-backup"
        || manifest.version != 1
        || manifest.scope != scope
        || native_io::digest(library.as_bytes()) != manifest.library_sha256
        || manifest.assets.len() > MAX_ASSETS
    {
        return Err(invalid());
    }
    if let Some(text) = design {
        if text.len() as u64 > native_io::MAX_DESIGN_BYTES
            || Some(native_io::digest(text.as_bytes())) != manifest.design_sha256
        {
            return Err(integrity());
        }
        serde_json::from_str::<Value>(text)?;
    } else if manifest.design_sha256.is_some() {
        return Err(invalid());
    }
    let albums = data["data"]["library"]["userAlbums"]
        .as_array()
        .ok_or_else(invalid)?;
    let catalog = data["data"]["catalog"]["albums"]
        .as_array()
        .ok_or_else(invalid)?;
    let mut paths = HashSet::new();
    let mut total = 0u64;
    let mut cover_bytes = 0u64;
    let mut cover_count = 0;
    let mut per_album = std::collections::HashMap::<String, usize>::new();
    for asset in &manifest.assets {
        if !["audio", "cover"].contains(&asset.kind.as_str())
            || asset.path != Asset::generated(&asset.kind, asset.metadata.clone())?.path
            || !paths.insert(asset.path.to_ascii_lowercase())
            || string(&asset.metadata, "scope")? != scope
            || !hash_valid(asset.hash()?)
            || asset.size()? == 0
            || asset.size()? > native_io::MAX_NATIVE_FILE_BYTES
        {
            return Err(invalid());
        }
        total = total
            .checked_add(asset.size()?)
            .filter(|n| *n <= MAX_ARCHIVE)
            .ok_or_else(invalid)?;
        if asset.kind == "audio" {
            let album = string(&asset.metadata, "userAlbumId")?;
            if !albums.iter().any(|a| a["id"] == album) {
                return Err(invalid());
            }
            let count = per_album.entry(album.into()).or_default();
            *count += 1;
            if *count > media::MAX_ALBUM_LINKS {
                return Err(invalid());
            }
            if let Some(track) = asset.metadata.get("trackId").filter(|v| !v.is_null()) {
                let tracks = data["data"]["catalog"]["tracks"]
                    .as_array()
                    .ok_or_else(invalid)?;
                let entry = albums
                    .iter()
                    .find(|a| a["id"] == album)
                    .ok_or_else(invalid)?;
                if !tracks
                    .iter()
                    .any(|t| t["id"] == *track && t["albumId"] == entry["albumId"])
                {
                    return Err(invalid());
                }
            }
            let name = string(&asset.metadata, "name")?;
            if name.is_empty()
                || name.len() > 1024
                || name
                    .chars()
                    .any(|c| c.is_control() || c == '/' || c == '\\')
            {
                return Err(invalid());
            }
        } else {
            cover_count += 1;
            cover_bytes += asset.size()?;
            if cover_count > 5000
                || cover_bytes > 128 * 1024 * 1024
                || asset.size()? > 128 * 1024
                || asset.metadata["mime"] != "image/jpeg"
                || !catalog.iter().any(|a| {
                    a["id"] == asset.metadata["albumId"]
                        && a["coverUrl"] == asset.metadata["sourceUrl"]
                        && a.get("coverImage").is_none_or(Value::is_null)
                })
            {
                return Err(invalid());
            }
        }
    }
    if manifest.assets.iter().filter(|a| a.kind == "audio").count() > media::MAX_LINKS {
        return Err(invalid());
    }
    Ok(())
}
fn options() -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .large_file(true)
}
fn restored_relative(asset: &Asset) -> NativeResult<PathBuf> {
    if asset.kind == "cover" {
        return Ok(PathBuf::from(&asset.path));
    }
    let original = Path::new(string(&asset.metadata, "name")?)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("audio");
    let clean: String = original
        .chars()
        .take(90)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let stem = clean.trim_matches([' ', '.']);
    let extension = match string(&asset.metadata, "mime")? {
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        "audio/webm" => "webm",
        "audio/mp4" => "m4a",
        "audio/aac" => "aac",
        _ => return Err(invalid()),
    };
    Ok(PathBuf::from("audio").join(format!(
        "{}-{}.{}",
        asset.id()?,
        if stem.is_empty() { "audio" } else { stem },
        extension
    )))
}
fn zip_text(
    zip: &mut ZipWriter<tempfile::NamedTempFile>,
    name: &str,
    text: &str,
) -> NativeResult<()> {
    zip.start_file(name, options())?;
    zip.write_all(text.as_bytes())?;
    Ok(())
}
fn read_entry(zip: &mut ZipArchive<File>, name: &str, max: u64) -> NativeResult<String> {
    let mut file = zip.by_name(name)?;
    if file.size() > max {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    (&mut file).take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(invalid());
    }
    String::from_utf8(bytes).map_err(|_| invalid())
}
fn read_archive(path: &Path) -> NativeResult<(Inspection, Manifest)> {
    let mut zip = ZipArchive::new(File::open(path)?)?;
    if zip.len() > MAX_ASSETS + 3 {
        return Err(invalid());
    }
    let library = read_entry(&mut zip, "library.json", native_io::MAX_LIBRARY_BYTES)?;
    let manifest = if zip.index_for_name("desktop-manifest.json").is_some() {
        serde_json::from_str::<Manifest>(&read_entry(
            &mut zip,
            "desktop-manifest.json",
            native_io::MAX_MANIFEST_BYTES,
        )?)?
    } else {
        // Existing web ZIP 1–3: retain their metadata and hashes, normalize paths only in the restored directory.
        let old: Value = serde_json::from_str(&read_entry(
            &mut zip,
            "audio-manifest.json",
            4 * 1024 * 1024,
        )?)?;
        if old["format"] != "auditorium-audio-backup"
            || ![Some(1), Some(2), Some(3)].contains(&old["version"].as_u64())
        {
            return Err(invalid());
        }
        let (_, scope) = scope_of(&library)?;
        let mut assets = vec![];
        for (key, kind) in [("attachments", "audio"), ("covers", "cover")] {
            if let Some(rows) = old[key].as_array() {
                for row in rows {
                    let mut metadata = row.clone();
                    let obj = metadata.as_object_mut().ok_or_else(invalid)?;
                    let path = obj
                        .remove("path")
                        .and_then(|v| v.as_str().map(str::to_owned))
                        .ok_or_else(invalid)?;
                    obj.insert("scope".into(), Value::String(scope.clone()));
                    let mut asset = Asset::generated(kind, metadata)?;
                    let expected = if kind == "cover" {
                        asset.path.replacen("cover/", "covers/", 1)
                    } else {
                        asset.path.clone()
                    };
                    if path != expected {
                        return Err(invalid());
                    }
                    asset.path = path;
                    assets.push(asset);
                }
            }
        }
        Manifest {
            format: "auditorium-desktop-backup".into(),
            version: 1,
            scope,
            library_sha256: string(&old, "librarySha256")?.into(),
            design_sha256: old
                .get("design")
                .map(|v| string(v, "sha256").map(str::to_owned))
                .transpose()?,
            assets,
        }
    };
    let design = if manifest.design_sha256.is_some() {
        Some(read_entry(
            &mut zip,
            "design.json",
            native_io::MAX_DESIGN_BYTES,
        )?)
    } else {
        None
    };
    let mut normalized = manifest.clone();
    for asset in &mut normalized.assets {
        asset.path = Asset::generated(&asset.kind, asset.metadata.clone())?.path;
    }
    validate(&normalized, &library, design.as_deref())?;
    let mut expected: HashSet<String> = manifest.assets.iter().map(|a| a.path.clone()).collect();
    expected.insert("library.json".into());
    expected.insert(
        if zip.index_for_name("desktop-manifest.json").is_some() {
            "desktop-manifest.json"
        } else {
            "audio-manifest.json"
        }
        .into(),
    );
    if design.is_some() {
        expected.insert("design.json".into());
    }
    if expected.len() != zip.len() {
        return Err(invalid());
    }
    for i in 0..zip.len() {
        let entry = zip.by_index(i)?;
        if !expected.remove(entry.name()?.as_ref())
            || entry.is_dir()
            || entry.is_symlink()
            || entry.encrypted()
            || ![
                zip::CompressionMethod::Stored,
                zip::CompressionMethod::Deflated,
            ]
            .contains(&entry.compression())
        {
            return Err(invalid());
        }
        if let Some(asset) = manifest
            .assets
            .iter()
            .find(|a| a.path == entry.name().unwrap_or_default())
            && entry.size() != asset.size()?
        {
            return Err(invalid());
        }
    }
    let total_bytes = manifest
        .assets
        .iter()
        .try_fold(0u64, |n, a| Ok::<_, NativeError>(n + a.size()?))?;
    Ok((
        Inspection {
            id: uuid::Uuid::new_v4().to_string(),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            library,
            design,
            assets: normalized.assets,
            total_bytes,
        },
        manifest,
    ))
}

#[tauri::command]
pub async fn desktop_backup_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    library: String,
    design: Option<String>,
    assets: Vec<Asset>,
    job_id: String,
) -> NativeResult<Option<String>> {
    let job = state.begin(job_id.clone())?;
    let store = state.store.clone();
    let result=tauri::async_runtime::spawn_blocking(move || {
        let (_,scope)=scope_of(&library)?;
        let mut manifest=Manifest {format:"auditorium-desktop-backup".into(),version:1,scope:scope.clone(),library_sha256:native_io::digest(library.as_bytes()),design_sha256:design.as_ref().map(|v|native_io::digest(v.as_bytes())),assets};
        let uploaded=manifest.assets.len(); let registry=store.read()?; let mut sources=vec![];
        let data:Value=serde_json::from_str(&library)?;
        for row in registry.media.into_iter().filter(|r|r.scope==scope && data["data"]["library"]["userAlbums"].as_array().is_some_and(|albums|albums.iter().any(|a|a["id"]==r.user_album_id))) {
            if manifest.assets.iter().any(|a|a.kind=="audio" && a.metadata["id"]==row.id) {continue}
            let asset=Asset::generated("audio",json!({"id":row.id,"scope":scope,"userAlbumId":row.user_album_id,"name":row.name,"size":row.size,"mime":row.mime,"sha256":row.sha256,"trackId":row.track_id}))?;
            sources.push((asset.clone(),row.path)); manifest.assets.push(asset);
        }
        validate(&manifest,&library,design.as_deref())?;
        let Some(destination)=crate::dialogs::save(&app,"Guardar respaldo completo","auditorium-completo.auditorium",&["auditorium"],"save-backup")? else {return Ok(None)};
        if destination.extension().and_then(|v|v.to_str())!=Some("auditorium") {return Err(NativeError::new("extension","Guarda el respaldo con la extensión .auditorium."))}
        crate::partial_files::clean_selected(&store.root,destination.parent().ok_or_else(invalid)?)?;
        let tmp=tempfile::Builder::new().prefix(&format!(".auditorium-{job_id}-")).suffix(".partial").tempfile_in(destination.parent().ok_or_else(invalid)?)?;
        let partial=crate::partial_files::PartialFile::register(&store.root,tmp.path(),&job_id)?;
        let mut zip=ZipWriter::new(tmp);
        zip_text(&mut zip,"library.json",&library)?;
        if let Some(text)=design {zip_text(&mut zip,"design.json",&text)?;}
        Ok(Some(Export{id:job_id,zip,destination,manifest,sources,next:0,uploaded,writing:None,job,_partial:partial}))
    }).await.map_err(|_|invalid())??;
    let id = result.as_ref().map(|v| v.id.clone());
    *state.backups.export.lock().map_err(|_| invalid())? = result;
    Ok(id)
}

#[tauri::command]
pub fn desktop_backup_chunk(
    state: tauri::State<'_, DesktopState>,
    request: Request<'_>,
) -> NativeResult<()> {
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(invalid)
    };
    let id = header("x-backup-id")?;
    let index: usize = header("x-asset-index")?.parse().map_err(|_| invalid())?;
    let offset: u64 = header("x-asset-offset")?.parse().map_err(|_| invalid())?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    if bytes.is_empty() || bytes.len() > 1024 * 1024 {
        return Err(invalid());
    }
    let mut guard = state.backups.export.lock().map_err(|_| invalid())?;
    let e = guard.as_mut().filter(|e| e.id == id).ok_or_else(invalid)?;
    e.job.cancel.check()?;
    if index != e.next || index >= e.uploaded {
        return Err(invalid());
    }
    if e.writing.is_none() {
        if offset != 0 {
            return Err(invalid());
        }
        let asset = e.manifest.assets[index].clone();
        e.zip.start_file(&asset.path, options())?;
        e.writing = Some(Writing {
            asset,
            bytes: 0,
            hash: Sha256::new(),
        });
    }
    let w = e.writing.as_mut().ok_or_else(invalid)?;
    if offset != w.bytes || w.bytes + bytes.len() as u64 > w.asset.size()? {
        return Err(invalid());
    }
    e.zip.write_all(bytes)?;
    w.hash.update(bytes);
    w.bytes += bytes.len() as u64;
    if w.bytes == w.asset.size()? {
        let w = e.writing.take().ok_or_else(invalid)?;
        let hash = w
            .hash
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        if hash != w.asset.hash()? {
            return Err(integrity());
        }
        e.next += 1;
    }
    Ok(())
}
#[tauri::command]
pub async fn desktop_backup_finish(
    state: tauri::State<'_, DesktopState>,
    id: String,
    progress: Channel<Progress>,
) -> NativeResult<()> {
    let mut e = state
        .backups
        .export
        .lock()
        .map_err(|_| invalid())?
        .take()
        .filter(|e| e.id == id)
        .ok_or_else(invalid)?;
    tauri::async_runtime::spawn_blocking(move || {
        if e.next != e.uploaded || e.writing.is_some() {
            return Err(invalid());
        }
        let total = e
            .manifest
            .assets
            .iter()
            .try_fold(0u64, |n, a| Ok::<_, NativeError>(n + a.size()?))?;
        let mut done = e
            .manifest
            .assets
            .iter()
            .take(e.uploaded)
            .try_fold(0u64, |n, a| Ok::<_, NativeError>(n + a.size()?))?;
        let mut reporter = Reporter::new(progress);
        for (i, (asset, path)) in e.sources.iter().enumerate() {
            e.job.cancel.check()?;
            let mut source = File::open(path)?;
            e.zip.start_file(&asset.path, options())?;
            let hash = native_io::stream_hash(
                &mut source,
                &mut e.zip,
                asset.size()?,
                &e.job.cancel,
                |bytes| {
                    reporter.send(
                        Progress {
                            phase: "Copiando archivos".into(),
                            completed_bytes: done + bytes,
                            total_bytes: total,
                            completed_files: e.uploaded + i,
                            total_files: e.manifest.assets.len(),
                            name: asset.metadata["name"].as_str().unwrap_or("Audio").into(),
                        },
                        false,
                    )
                },
            )?;
            if hash != asset.hash()? {
                return Err(integrity());
            }
            done += asset.size()?;
        }
        e.job.cancel.check()?;
        zip_text(
            &mut e.zip,
            "desktop-manifest.json",
            &serde_json::to_string(&e.manifest)?,
        )?;
        let file = e.zip.finish()?;
        file.as_file().sync_all()?;
        e.job.cancel.check()?;
        file.persist(&e.destination)
            .map_err(|e| NativeError::from(e.error))?;
        e._partial.mark_saved();
        reporter.send(
            Progress {
                phase: "Respaldo guardado".into(),
                completed_bytes: total,
                total_bytes: total,
                completed_files: e.manifest.assets.len(),
                total_files: e.manifest.assets.len(),
                name: String::new(),
            },
            true,
        );
        Ok(())
    })
    .await
    .map_err(|_| invalid())?
}
#[tauri::command]
pub fn desktop_backup_discard(
    state: tauri::State<'_, DesktopState>,
    id: String,
) -> NativeResult<()> {
    let mut guard = state.backups.export.lock().map_err(|_| invalid())?;
    if guard.as_ref().is_some_and(|e| e.id == id) {
        *guard = None;
    }
    let mut selected = state.backups.selected.lock().map_err(|_| invalid())?;
    if selected.as_ref().is_some_and(|e| e.view.id == id) {
        *selected = None;
    }
    Ok(())
}
#[tauri::command]
pub async fn desktop_backup_inspect(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
) -> NativeResult<Option<Inspection>> {
    state.ensure_idle()?;
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = crate::dialogs::file(
            &app,
            "Abrir respaldo completo",
            &["auditorium", "zip"],
            "open-backup",
        )?
        else {
            return Ok::<_, NativeError>(None);
        };
        let (view, manifest) = read_archive(&path)?;
        Ok(Some(Selected {
            view,
            path,
            manifest,
        }))
    })
    .await
    .map_err(|_| invalid())??;
    let view = selected.as_ref().map(|s| s.view.clone());
    *state.backups.selected.lock().map_err(|_| invalid())? = selected;
    Ok(view)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri supplies the app/state and IPC arguments separately.
pub async fn desktop_backup_extract(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    id: String,
    expected: Value,
    repository_name: String,
    apply_design: bool,
    job_id: String,
    progress: Channel<Progress>,
) -> NativeResult<Option<Recovery>> {
    validate_repository_name(&repository_name)?;
    let job = state.begin(job_id)?;
    let root = state.store.root.clone();
    if root.join("restore-journal.json").exists() {
        return Err(NativeError::new(
            "pending",
            "Hay una restauración pendiente. Vuelve a abrir la aplicación para completarla.",
        ));
    }
    let selected = state
        .backups
        .selected
        .lock()
        .map_err(|_| invalid())?
        .as_ref()
        .filter(|s| s.view.id == id)
        .cloned()
        .ok_or_else(invalid)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(parent) =
            crate::dialogs::folder(&app, "Dónde guardar el audio restaurado", "restore-folder")?
        else {
            return Ok(None);
        };
        let (again, _) = read_archive(&selected.path)?;
        if again.library != selected.view.library
            || again.design != selected.view.design
            || serde_json::to_vec(&again.assets)? != serde_json::to_vec(&selected.view.assets)?
        {
            return Err(integrity());
        }
        let directory = tempfile::Builder::new()
            .prefix("Auditorium-")
            .tempdir_in(parent)?;
        let mut zip = ZipArchive::new(File::open(&selected.path)?)?;
        let mut reporter = Reporter::new(progress);
        let mut done = 0u64;
        let mut modified = std::collections::HashMap::new();
        for (index, asset) in selected.manifest.assets.iter().enumerate() {
            job.cancel.check()?;
            let generated = Asset::generated(&asset.kind, asset.metadata.clone())?;
            let target = directory.path().join(restored_relative(&generated)?);
            fs::create_dir_all(target.parent().ok_or_else(invalid)?)?;
            let mut output = File::options().write(true).create_new(true).open(&target)?;
            let mut entry = zip.by_name(&asset.path)?;
            let hash = native_io::stream_hash(
                &mut entry,
                &mut output,
                asset.size()?,
                &job.cancel,
                |bytes| {
                    reporter.send(
                        Progress {
                            phase: "Restaurando archivos".into(),
                            completed_bytes: done + bytes,
                            total_bytes: selected.view.total_bytes,
                            completed_files: index,
                            total_files: selected.view.assets.len(),
                            name: asset.metadata["name"].as_str().unwrap_or("Portada").into(),
                        },
                        false,
                    )
                },
            )?;
            if hash != asset.hash()? {
                return Err(integrity());
            }
            output.sync_all()?;
            if asset.kind == "audio" {
                let mut header = [0u8; 32];
                let count = File::open(&target)?.read(&mut header)?;
                if native_io::audio_mime(&header[..count]) != Some(string(&asset.metadata, "mime")?)
                {
                    return Err(integrity());
                }
            } else {
                verify_jpeg(
                    &native_io::read_small(&target, 128 * 1024)?,
                    &asset.metadata,
                )?;
            }
            done += asset.size()?;
            modified.insert(generated.path, media::modified(&fs::metadata(target)?)?);
        }
        job.cancel.check()?;
        let (_, scope) = scope_of(&selected.view.library)?;
        let recovery = Recovery {
            version: 1,
            id: selected.view.id,
            library: selected.view.library,
            design: if apply_design {
                selected.view.design
            } else {
                None
            },
            expected,
            repository_name,
            scope,
            directory: directory.path().to_path_buf(),
            assets: selected.view.assets,
            modified,
        };
        native_io::atomic_write(
            &root.join("restore-journal.json"),
            &serde_json::to_vec(&recovery)?,
        )?;
        let _ = directory.keep();
        Ok(Some(recovery))
    })
    .await
    .map_err(|_| invalid())?
}
fn verify_jpeg(bytes: &[u8], meta: &Value) -> NativeResult<()> {
    if !bytes.starts_with(&[255, 216]) {
        return Err(integrity());
    }
    let mut cursor = 2;
    while cursor + 3 < bytes.len() {
        if bytes[cursor] != 255 {
            break;
        }
        cursor += 1;
        while bytes.get(cursor) == Some(&255) {
            cursor += 1;
        }
        let Some(&marker) = bytes.get(cursor) else {
            break;
        };
        cursor += 1;
        if marker == 217 || marker == 218 {
            break;
        }
        if marker == 1 || (208..=215).contains(&marker) {
            continue;
        }
        if cursor + 2 > bytes.len() {
            break;
        }
        let len = u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]) as usize;
        if len < 2 || cursor + len > bytes.len() {
            break;
        }
        if [
            192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
        ]
        .contains(&marker)
            && len >= 8
        {
            let h = u16::from_be_bytes([bytes[cursor + 3], bytes[cursor + 4]]) as u64;
            let w = u16::from_be_bytes([bytes[cursor + 5], bytes[cursor + 6]]) as u64;
            return if (1..=500).contains(&w)
                && (1..=500).contains(&h)
                && meta["width"] == w
                && meta["height"] == h
            {
                Ok(())
            } else {
                Err(integrity())
            };
        }
        cursor += len;
    }
    Err(integrity())
}
fn validate_repository_name(name: &str) -> NativeResult<()> {
    if name == "auditorium"
        || (name.starts_with("auditorium-account:")
            && name.len() <= 256
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b":.-".contains(&c)))
    {
        Ok(())
    } else {
        Err(invalid())
    }
}
pub fn pending(store: &MediaStore) -> NativeResult<Option<Recovery>> {
    let path = store.root.join("restore-journal.json");
    if !path.exists() {
        return Ok(None);
    }
    let recovery: Recovery =
        serde_json::from_slice(&native_io::read_small(&path, 64 * 1024 * 1024)?)?;
    validate_repository_name(&recovery.repository_name)?;
    let (_, scope) = scope_of(&recovery.library)?;
    if recovery.version != 1 || scope != recovery.scope || !recovery.directory.is_absolute() {
        return Err(invalid());
    }
    let expected_scope = format!(
        "{}:{}",
        string(&recovery.expected, "userId")?,
        string(&recovery.expected, "createdAt")?
    );
    native_io::validate_scope(&expected_scope)?;
    validate(
        &Manifest {
            format: "auditorium-desktop-backup".into(),
            version: 1,
            scope,
            library_sha256: native_io::digest(recovery.library.as_bytes()),
            design_sha256: recovery
                .design
                .as_ref()
                .map(|s| native_io::digest(s.as_bytes())),
            assets: recovery.assets.clone(),
        },
        &recovery.library,
        recovery.design.as_deref(),
    )?;
    for asset in &recovery.assets {
        if asset.path != Asset::generated(&asset.kind, asset.metadata.clone())?.path {
            return Err(invalid());
        }
    }
    Ok(Some(recovery))
}
#[tauri::command]
pub fn desktop_restore_pending(
    state: tauri::State<'_, DesktopState>,
) -> NativeResult<Option<Recovery>> {
    pending(&state.store)
}
#[tauri::command]
pub async fn desktop_restore_commit(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
    id: String,
    scope: String,
) -> NativeResult<()> {
    crate::dialogs::restore_commit_fault(&app)?;
    state.ensure_idle()?;
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let r = pending(&store)?
            .filter(|r| r.id == id && r.scope == scope)
            .ok_or_else(invalid)?;
        store.update(|index| {
            index.media.retain(|m| m.scope != scope);
            index.covers.retain(|c| c.metadata["scope"] != scope);
            for a in &r.assets {
                let path = r.directory.join(restored_relative(a)?);
                let meta = fs::metadata(&path)?;
                if meta.len() != a.size()?
                    || r.modified.get(&a.path) != Some(&media::modified(&meta)?)
                {
                    return Err(integrity());
                }
                if a.kind == "audio" {
                    let row = Media {
                        id: a.id()?.into(),
                        scope: scope.clone(),
                        user_album_id: string(&a.metadata, "userAlbumId")?.into(),
                        name: string(&a.metadata, "name")?.into(),
                        path,
                        size: a.size()?,
                        modified: media::modified(&meta)?,
                        sha256: a.hash()?.into(),
                        mime: string(&a.metadata, "mime")?.into(),
                        managed: true,
                        track_id: a.metadata["trackId"].as_str().map(str::to_owned),
                    };
                    if let Some(existing) = index
                        .media
                        .iter()
                        .find(|m| m.scope == scope && m.id == row.id)
                    {
                        if existing != &row {
                            return Err(invalid());
                        }
                    } else {
                        index.media.push(row);
                    }
                } else if !index
                    .covers
                    .iter()
                    .any(|c| c.metadata == a.metadata && c.path == path)
                {
                    index.covers.push(ImportedCover {
                        metadata: a.metadata.clone(),
                        path,
                    });
                }
            }
            Ok(())
        })?;
        fs::remove_file(store.root.join("restore-journal.json"))?;
        Ok(())
    })
    .await
    .map_err(|_| invalid())?
}
#[tauri::command]
pub fn desktop_cover_list(
    state: tauri::State<'_, DesktopState>,
    scope: String,
) -> NativeResult<Vec<Value>> {
    native_io::validate_scope(&scope)?;
    Ok(state
        .store
        .read()?
        .covers
        .into_iter()
        .filter(|c| c.metadata["scope"] == scope)
        .map(|c| c.metadata)
        .collect())
}
#[tauri::command]
pub async fn desktop_cover_read(
    state: tauri::State<'_, DesktopState>,
    scope: String,
    album_id: String,
) -> NativeResult<Response> {
    native_io::validate_scope(&scope)?;
    native_io::validate_id(&album_id)?;
    let row = state
        .store
        .read()?
        .covers
        .into_iter()
        .find(|c| c.metadata["scope"] == scope && c.metadata["albumId"] == album_id)
        .ok_or_else(invalid)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = native_io::read_small(&row.path, 128 * 1024)?;
        if native_io::digest(&bytes) != string(&row.metadata, "sha256")? {
            return Err(integrity());
        }
        verify_jpeg(&bytes, &row.metadata)?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|_| invalid())?
}

#[cfg(test)]
mod tests {
    use super::*;
    const USER: &str = "00000000-0000-4000-8000-000000000001";
    const ALBUM: &str = "00000000-0000-4000-8000-000000000002";
    const ENTRY: &str = "00000000-0000-4000-8000-000000000003";
    const FILE: &str = "00000000-0000-4000-8000-000000000004";
    fn fixture() -> (String, Manifest) {
        let library=json!({"format":"auditorium-backup","data":{"identity":{"userId":USER,"createdAt":"2026-12-07T00:00:00.000Z"},"library":{"userAlbums":[{"id":ENTRY,"albumId":ALBUM}]},"catalog":{"albums":[{"id":ALBUM}],"tracks":[]}}}).to_string();
        let (_, scope) = scope_of(&library).unwrap();
        let asset=Asset::generated("audio",json!({"id":FILE,"scope":scope,"userAlbumId":ENTRY,"name":"audio.wav","mime":"audio/wav","size":32,"sha256":native_io::digest(&[0;32])})).unwrap();
        let manifest = Manifest {
            format: "auditorium-desktop-backup".into(),
            version: 1,
            scope,
            library_sha256: native_io::digest(library.as_bytes()),
            design_sha256: None,
            assets: vec![asset],
        };
        (library, manifest)
    }
    fn archive(path: &Path, library: &str, manifest: &Manifest, extra: Option<&str>) {
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in [
            ("library.json", library.as_bytes()),
            (
                "desktop-manifest.json",
                serde_json::to_string(manifest).unwrap().as_bytes(),
            ),
            (manifest.assets[0].path.as_str(), &[0; 32]),
        ] {
            zip.start_file(name, options()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        if let Some(name) = extra {
            zip.start_file(name, options()).unwrap();
            zip.write_all(b"unexpected").unwrap();
        }
        zip.finish().unwrap();
    }
    #[test]
    fn archive_inspection_rejects_paths_extras_and_inconsistent_metadata_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.auditorium");
        let (library, manifest) = fixture();
        archive(&path, &library, &manifest, None);
        let (view, _) = read_archive(&path).unwrap();
        assert_eq!(view.total_bytes, 32);
        assert_eq!(view.assets.len(), 1);
        archive(&path, &library, &manifest, Some("../outside.wav"));
        assert!(read_archive(&path).is_err());
        archive(&path, &library, &manifest, Some("undeclared.txt"));
        assert!(read_archive(&path).is_err());
        let mut corrupt = manifest.clone();
        corrupt.assets[0].metadata["size"] = json!(33);
        archive(&path, &library, &corrupt, None);
        assert!(read_archive(&path).is_err());
        corrupt = manifest.clone();
        corrupt.library_sha256 = "0".repeat(64);
        archive(&path, &library, &corrupt, None);
        assert!(read_archive(&path).is_err());
        assert!(!dir.path().parent().unwrap().join("outside.wav").exists());
    }
    #[test]
    fn references_and_duplicate_ids_are_checked_for_native_audio_without_web_size_limits() {
        let (library, mut manifest) = fixture();
        manifest.assets[0].metadata["size"] = json!(512u64 * 1024 * 1024);
        assert!(validate(&manifest, &library, None).is_ok());
        manifest.assets.push(manifest.assets[0].clone());
        assert!(validate(&manifest, &library, None).is_err());
        manifest.assets.pop();
        manifest.assets[0].path = "audio/../../outside.bin".into();
        assert!(validate(&manifest, &library, None).is_err());
        manifest.assets[0].path = Asset::generated("audio", manifest.assets[0].metadata.clone())
            .unwrap()
            .path;
        manifest.assets[0].metadata["scope"] = json!(format!("{ALBUM}:other"));
        assert!(validate(&manifest, &library, None).is_err());
        manifest.assets[0].metadata["scope"] = json!(manifest.scope);
        manifest.assets[0].metadata["trackId"] = json!(ALBUM);
        assert!(validate(&manifest, &library, None).is_err());
    }
    #[test]
    fn restored_audio_has_a_readable_name_and_correct_extension_without_path_or_device_names() {
        let (_, manifest) = fixture();
        let mut asset = manifest.assets[0].clone();
        asset.metadata["name"] = json!("CON: ensayo?.bin");
        let relative = restored_relative(&asset).unwrap();
        assert_eq!(
            relative,
            PathBuf::from(format!("audio/{FILE}-CON_ ensayo_.wav"))
        );
        assert_eq!(relative.components().count(), 2);
        assert!(!relative.is_absolute());
    }
    #[test]
    fn old_web_zip_manifest_is_read_without_loading_its_audio_into_memory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.zip");
        let (library, manifest) = fixture();
        let mut metadata = manifest.assets[0].metadata.clone();
        let obj = metadata.as_object_mut().unwrap();
        obj.remove("scope");
        obj.insert("path".into(), json!(manifest.assets[0].path));
        let old = json!({"format":"auditorium-audio-backup","version":1,"identity":{"userId":USER,"createdAt":"2026-12-07T00:00:00.000Z"},"librarySha256":manifest.library_sha256,"attachments":[metadata]});
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        for (name, text) in [
            ("library.json", library),
            ("audio-manifest.json", old.to_string()),
        ] {
            zip.start_file(name, options()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.start_file(&manifest.assets[0].path, options()).unwrap();
        zip.write_all(&[0; 32]).unwrap();
        zip.finish().unwrap();
        let (view, _) = read_archive(&path).unwrap();
        assert_eq!(view.assets[0].metadata["scope"], manifest.scope);
        assert_eq!(view.total_bytes, 32);
    }
    #[test]
    fn oversized_jpeg_dimensions_and_corrupt_restore_journals_are_reported() {
        let jpeg = [
            255, 216, 255, 192, 0, 11, 8, 0, 2, 0, 2, 1, 1, 17, 0, 255, 217,
        ];
        assert!(verify_jpeg(&jpeg, &json!({"width":2,"height":2})).is_ok());
        assert!(verify_jpeg(&jpeg, &json!({"width":501,"height":2})).is_err());
        let mut huge = jpeg;
        huge[9] = 255;
        assert!(verify_jpeg(&huge, &json!({"width":255,"height":2})).is_err());
        let dir = tempfile::tempdir().unwrap();
        let store = MediaStore::open(dir.path().into()).unwrap();
        native_io::atomic_write(&dir.path().join("restore-journal.json"), b"broken").unwrap();
        assert!(pending(&store).is_err());
        assert_eq!(
            fs::read(dir.path().join("restore-journal.json")).unwrap(),
            b"broken"
        );
    }
}
