use crate::{
    native_error::{NativeError, NativeResult},
    native_io::{self, Cancellation},
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};

pub const MAX_LINKS: usize = 20_000;
pub const MAX_ALBUM_LINKS: usize = 1_024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Media {
    pub id: String,
    pub scope: String,
    pub user_album_id: String,
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub modified: String,
    pub sha256: String,
    pub mime: String,
    pub managed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportedCover {
    pub metadata: serde_json::Value,
    pub path: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Registry {
    pub version: u32,
    pub media: Vec<Media>,
    pub covers: Vec<ImportedCover>,
}

impl Default for Registry {
    fn default() -> Self {
        Self {
            version: 1,
            media: vec![],
            covers: vec![],
        }
    }
}

pub struct MediaStore {
    pub root: PathBuf,
    registry: Mutex<NativeResult<Registry>>,
}

impl MediaStore {
    pub fn open(root: PathBuf) -> NativeResult<Self> {
        fs::create_dir_all(&root)?;
        let index = root.join("linked-files.json");
        let registry = if index.exists() {
            native_io::read_small(&index, native_io::MAX_MANIFEST_BYTES)
                .and_then(|bytes| {
                    serde_json::from_slice::<Registry>(&bytes).map_err(NativeError::from)
                })
                .and_then(|registry| {
                    validate_registry(&registry)?;
                    Ok(registry)
                })
        } else {
            Ok(Registry::default())
        };
        Ok(Self {
            root,
            registry: Mutex::new(registry),
        })
    }

    pub fn read(&self) -> NativeResult<Registry> {
        self.registry
            .lock()
            .map_err(|_| NativeError::new("busy", "Vuelve a abrir la aplicación para continuar."))?
            .clone()
    }

    pub fn update<T>(
        &self,
        change: impl FnOnce(&mut Registry) -> NativeResult<T>,
    ) -> NativeResult<T> {
        let mut guard = self.registry.lock().map_err(|_| {
            NativeError::new("busy", "Vuelve a abrir la aplicación para continuar.")
        })?;
        let mut next = guard.clone()?;
        let result = change(&mut next)?;
        validate_registry(&next)?;
        let bytes = serde_json::to_vec(&next)?;
        if bytes.len() as u64 > native_io::MAX_MANIFEST_BYTES {
            return Err(NativeError::new(
                "limit",
                "El registro de archivos está completo.",
            ));
        }
        native_io::atomic_write(&self.root.join("linked-files.json"), &bytes)?;
        *guard = Ok(next);
        Ok(result)
    }

    pub fn list(&self, scope: &str, album: &str) -> NativeResult<Vec<Media>> {
        native_io::validate_scope(scope)?;
        native_io::validate_id(album)?;
        Ok(self
            .read()?
            .media
            .into_iter()
            .filter(|row| row.scope == scope && row.user_album_id == album)
            .collect())
    }

    pub fn get(&self, scope: &str, id: &str) -> NativeResult<Media> {
        native_io::validate_scope(scope)?;
        native_io::validate_id(id)?;
        self.read()?
            .media
            .into_iter()
            .find(|row| row.scope == scope && row.id == id)
            .ok_or_else(|| {
                NativeError::new("missing", "No encontramos ese archivo en esta biblioteca.")
            })
    }

    pub fn add_paths(
        &self,
        scope: &str,
        album: &str,
        paths: &[PathBuf],
        cancel: &Cancellation,
        mut progress: impl FnMut(u64, u64, usize, usize, &str),
    ) -> NativeResult<Vec<Media>> {
        native_io::validate_scope(scope)?;
        native_io::validate_id(album)?;
        if paths.len() > MAX_ALBUM_LINKS {
            return Err(NativeError::new(
                "limit",
                "Selecciona hasta 1.024 archivos de este álbum.",
            ));
        }
        let mut paths = paths
            .iter()
            .map(|path| canonical_audio(path))
            .collect::<NativeResult<Vec<_>>>()?;
        paths.sort_by_key(|path| path_key(path));
        paths.dedup_by(|a, b| path_key(a) == path_key(b));
        let total = paths.iter().try_fold(0_u64, |sum, path| {
            fs::metadata(path).map(|meta| sum.saturating_add(meta.len()))
        })?;
        let mut completed = 0;
        let mut prepared = Vec::new();
        for (number, path) in paths.iter().enumerate() {
            cancel.check()?;
            let before = fs::metadata(path)?;
            let size = before.len();
            if size == 0 || size > native_io::MAX_NATIVE_FILE_BYTES {
                return Err(NativeError::new(
                    "limit",
                    "Uno de los archivos está vacío o supera el tamaño admitido.",
                ));
            }
            let modified_at = modified(&before)?;
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| {
                    NativeError::new("name", "El nombre de un archivo no es compatible.")
                })?
                .to_string();
            let mut file = File::open(path)?;
            let mut header = [0; 32];
            let count = file.read(&mut header)?;
            let mime = native_io::audio_mime(&header[..count]).ok_or_else(|| {
                NativeError::new(
                    "unsupported",
                    format!("{name} no contiene un formato de audio compatible."),
                )
            })?;
            let sha256 = native_io::stream_hash(
                &mut File::open(path)?,
                &mut io::sink(),
                size,
                cancel,
                |read| progress(completed + read, total, number, paths.len(), &name),
            )?;
            let after = fs::metadata(path)?;
            if modified(&after)? != modified_at || after.len() != size {
                return Err(NativeError::new(
                    "changed",
                    format!("{name} cambió durante la lectura. Vuelve a seleccionarlo."),
                ));
            }
            completed += size;
            prepared.push(Media {
                id: uuid::Uuid::new_v4().to_string(),
                scope: scope.into(),
                user_album_id: album.into(),
                name,
                path: path.clone(),
                size,
                modified: modified_at,
                sha256,
                mime: mime.into(),
                managed: false,
                track_id: None,
            });
        }
        cancel.check()?;
        self.update(|registry| {
            cancel.check()?;
            for row in prepared {
                if !registry.media.iter().any(|old| {
                    old.scope == row.scope
                        && old.user_album_id == row.user_album_id
                        && path_key(&old.path) == path_key(&row.path)
                }) {
                    registry.media.push(row);
                }
            }
            Ok(registry
                .media
                .iter()
                .filter(|row| row.scope == scope && row.user_album_id == album)
                .cloned()
                .collect())
        })
    }

    pub fn remove(&self, scope: &str, id: &str) -> NativeResult<()> {
        self.get(scope, id)?;
        // Removing a reference never removes the user's music file.
        self.update(|registry| {
            registry
                .media
                .retain(|row| row.scope != scope || row.id != id);
            Ok(())
        })
    }

    pub fn relocate(
        &self,
        scope: &str,
        id: &str,
        path: &Path,
        cancel: &Cancellation,
        mut progress: impl FnMut(u64, u64, &str),
    ) -> NativeResult<Vec<Media>> {
        let old = self.get(scope, id)?;
        let path = canonical_audio(path)?;
        let before = fs::metadata(&path)?;
        if before.len() != old.size {
            return Err(NativeError::new(
                "different",
                "El archivo elegido es diferente. Elige el original o añade un vínculo nuevo.",
            ));
        }
        let stamp = modified(&before)?;
        let digest = native_io::stream_hash(
            &mut File::open(&path)?,
            &mut io::sink(),
            old.size,
            cancel,
            |done| progress(done, old.size, &old.name),
        )?;
        if digest != old.sha256 || modified(&fs::metadata(&path)?)? != stamp {
            return Err(NativeError::new(
                "different",
                "El archivo elegido no coincide con el original. El vínculo anterior se conserva.",
            ));
        }
        cancel.check()?;
        self.update(|registry| {
            cancel.check()?;
            if registry.media.iter().any(|row| {
                row.id != old.id
                    && row.scope == scope
                    && row.user_album_id == old.user_album_id
                    && path_key(&row.path) == path_key(&path)
            }) {
                return Err(NativeError::new(
                    "duplicate",
                    "Ese archivo ya está vinculado a este álbum.",
                ));
            }
            let row = registry
                .media
                .iter_mut()
                .find(|row| row.id == id && row.scope == scope)
                .ok_or_else(|| {
                    NativeError::new(
                        "changed",
                        "El vínculo cambió. Actualiza la lista antes de continuar.",
                    )
                })?;
            row.path = path;
            row.modified = stamp;
            Ok(registry
                .media
                .iter()
                .filter(|row| row.scope == scope && row.user_album_id == old.user_album_id)
                .cloned()
                .collect())
        })
    }

    pub fn playable(&self, scope: &str, id: &str) -> NativeResult<Media> {
        let row = self.get(scope, id)?;
        let meta = fs::metadata(&row.path)?;
        if !meta.is_file() || meta.len() != row.size || modified(&meta)? != row.modified {
            return Err(NativeError::new(
                "changed",
                "El archivo cambió desde que lo vinculaste. Vuelve a seleccionarlo para actualizar el vínculo.",
            ));
        }
        Ok(row)
    }
}

pub fn modified(meta: &fs::Metadata) -> NativeResult<String> {
    Ok(meta
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_err(|_| NativeError::new("changed", "No pudimos verificar la fecha del archivo."))?
        .as_nanos()
        .to_string())
}

pub fn canonical_audio(path: &Path) -> NativeResult<PathBuf> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(NativeError::new(
            "file",
            "Selecciona archivos de audio originales, no carpetas ni accesos directos.",
        ));
    }
    Ok(fs::canonicalize(path)?)
}

fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        text.replace('/', "\\").to_lowercase()
    } else {
        text
    }
}

fn validate_registry(registry: &Registry) -> NativeResult<()> {
    if registry.version != 1 || registry.media.len() > MAX_LINKS || registry.covers.len() > 5_000 {
        return Err(NativeError::new(
            "registry",
            "No pudimos leer el registro de archivos de esta versión. Los archivos y la colección se conservan.",
        ));
    }
    let mut seen = std::collections::HashSet::new();
    let mut albums = std::collections::HashMap::new();
    for row in &registry.media {
        native_io::validate_id(&row.id)?;
        native_io::validate_id(&row.user_album_id)?;
        native_io::validate_scope(&row.scope)?;
        if !row.path.is_absolute()
            || row.size == 0
            || row.size > native_io::MAX_NATIVE_FILE_BYTES
            || row.sha256.len() != 64
            || !row
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || ![
                "audio/wav",
                "audio/mpeg",
                "audio/flac",
                "audio/ogg",
                "audio/webm",
                "audio/mp4",
                "audio/aac",
            ]
            .contains(&row.mime.as_str())
            || !seen.insert((&row.scope, &row.id))
        {
            return Err(NativeError::new(
                "registry",
                "El registro de archivos no está completo. Restaura una copia de seguridad para recuperarlo.",
            ));
        }
        let count = albums.entry((&row.scope, &row.user_album_id)).or_insert(0);
        *count += 1;
        if *count > MAX_ALBUM_LINKS {
            return Err(NativeError::new(
                "limit",
                "Este álbum ya contiene el máximo de archivos vinculados.",
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const SCOPE: &str = "00000000-0000-4000-8000-000000000001:2026-12-06T00:00:00.000Z";
    const ALBUM: &str = "00000000-0000-4000-8000-000000000002";
    fn wav(path: &Path) {
        let mut bytes = vec![0; 1024];
        bytes[..4].copy_from_slice(b"RIFF");
        bytes[8..12].copy_from_slice(b"WAVE");
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn links_survive_reopening_and_unlinking_preserves_original() {
        let root = tempfile::tempdir().unwrap();
        let files = tempfile::tempdir().unwrap();
        let path = files.path().join("audio.wav");
        wav(&path);
        let store = MediaStore::open(root.path().into()).unwrap();
        let rows = store
            .add_paths(
                SCOPE,
                ALBUM,
                &[path.clone(), path.clone()],
                &Cancellation::default(),
                |_, _, _, _, _| {},
            )
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            store
                .add_paths(
                    SCOPE,
                    ALBUM,
                    std::slice::from_ref(&path),
                    &Cancellation::default(),
                    |_, _, _, _, _| {}
                )
                .unwrap()
                .len(),
            1
        );
        let reopened = MediaStore::open(root.path().into()).unwrap();
        assert_eq!(reopened.list(SCOPE, ALBUM).unwrap(), rows);
        reopened.remove(SCOPE, &rows[0].id).unwrap();
        assert!(path.exists());
        assert!(reopened.list(SCOPE, ALBUM).unwrap().is_empty());
    }

    #[test]
    fn cancelled_or_invalid_batch_does_not_partially_link() {
        let root = tempfile::tempdir().unwrap();
        let files = tempfile::tempdir().unwrap();
        let good = files.path().join("good.wav");
        wav(&good);
        let bad = files.path().join("invalid.mp3");
        fs::write(&bad, b"not audio").unwrap();
        let store = MediaStore::open(root.path().into()).unwrap();
        assert!(
            store
                .add_paths(
                    SCOPE,
                    ALBUM,
                    &[good.clone(), bad],
                    &Cancellation::default(),
                    |_, _, _, _, _| {}
                )
                .is_err()
        );
        assert!(store.read().unwrap().media.is_empty());
        let cancel = Cancellation::default();
        assert!(
            store
                .add_paths(SCOPE, ALBUM, &[good], &cancel, |_, _, _, _, _| cancel
                    .cancel())
                .is_err()
        );
        assert!(store.read().unwrap().media.is_empty());
    }

    #[test]
    fn changed_file_and_corrupt_index_are_reported_without_resetting_data() {
        let root = tempfile::tempdir().unwrap();
        let files = tempfile::tempdir().unwrap();
        let path = files.path().join("audio.wav");
        wav(&path);
        let store = MediaStore::open(root.path().into()).unwrap();
        let row = store
            .add_paths(
                SCOPE,
                ALBUM,
                std::slice::from_ref(&path),
                &Cancellation::default(),
                |_, _, _, _, _| {},
            )
            .unwrap()
            .remove(0);
        assert!(store.playable(SCOPE, &row.id).is_ok());
        fs::write(&path, [0]).unwrap();
        assert_eq!(store.playable(SCOPE, &row.id).unwrap_err().code, "changed");
        let index = root.path().join("linked-files.json");
        fs::write(&index, b"broken").unwrap();
        assert!(
            MediaStore::open(root.path().into())
                .unwrap()
                .read()
                .is_err()
        );
        assert_eq!(fs::read(index).unwrap(), b"broken");
    }

    #[test]
    fn moved_original_can_be_relocated_without_accepting_a_different_file() {
        let root = tempfile::tempdir().unwrap();
        let files = tempfile::tempdir().unwrap();
        let source = files.path().join("original.wav");
        wav(&source);
        let store = MediaStore::open(root.path().into()).unwrap();
        let old = store
            .add_paths(
                SCOPE,
                ALBUM,
                std::slice::from_ref(&source),
                &Cancellation::default(),
                |_, _, _, _, _| {},
            )
            .unwrap()
            .remove(0);
        let moved = files.path().join("moved.wav");
        fs::rename(&source, &moved).unwrap();
        assert!(store.playable(SCOPE, &old.id).is_err());
        let rows = store
            .relocate(
                SCOPE,
                &old.id,
                &moved,
                &Cancellation::default(),
                |_, _, _| {},
            )
            .unwrap();
        assert_eq!(rows[0].id, old.id);
        assert_eq!(rows[0].sha256, old.sha256);
        assert!(store.playable(SCOPE, &old.id).is_ok());
        let different = files.path().join("different.wav");
        fs::write(&different, vec![3_u8; old.size as usize]).unwrap();
        assert!(
            store
                .relocate(
                    SCOPE,
                    &old.id,
                    &different,
                    &Cancellation::default(),
                    |_, _, _| {}
                )
                .is_err()
        );
        assert_eq!(
            store.get(SCOPE, &old.id).unwrap().path,
            fs::canonicalize(moved).unwrap()
        );
    }
}
