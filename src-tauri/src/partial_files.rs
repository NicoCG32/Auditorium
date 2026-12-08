//! Recognize our interrupted exports without scanning drives or touching existing backups.
use crate::{
    native_error::{NativeError, NativeResult},
    native_io,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    id: String,
    parent: PathBuf,
    name: String,
    created: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Records {
    version: u32,
    files: Vec<Record>,
}
fn invalid() -> NativeError {
    NativeError::new(
        "temporary",
        "No pudimos revisar los archivos temporales del respaldo. Los respaldos anteriores y la colección se conservan.",
    )
}
fn creation(meta: &fs::Metadata) -> Option<String> {
    meta.created()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|t| t.as_nanos().to_string())
}
fn read(root: &Path) -> NativeResult<Records> {
    let path = root.join("backup-transfers.json");
    let records = if path.exists() {
        serde_json::from_slice::<Records>(&native_io::read_small(&path, 128 * 1024)?)?
    } else {
        Records {
            version: 1,
            files: vec![],
        }
    };
    if records.version != 1 || records.files.len() > 64 {
        return Err(invalid());
    }
    for record in &records.files {
        native_io::validate_id(&record.id)?;
        if !record.parent.is_absolute()
            || record.name.len() > 160
            || Path::new(&record.name).components().count() != 1
            || record
                .name
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
            || !record
                .name
                .starts_with(&format!(".auditorium-{}-", record.id))
            || !record.name.ends_with(".partial")
        {
            return Err(invalid());
        }
    }
    Ok(records)
}
fn write(root: &Path, records: &Records) -> NativeResult<()> {
    native_io::atomic_write(
        &root.join("backup-transfers.json"),
        &serde_json::to_vec(records)?,
    )
}
/// The folder is selected again by the user. Unavailable drives never delay app startup.
pub fn clean_selected(root: &Path, parent: &Path) -> NativeResult<()> {
    let selected = fs::canonicalize(parent)?;
    let mut records = read(root)?;
    let mut keep = vec![];
    for record in records.files {
        if record.parent != selected {
            keep.push(record);
            continue;
        }
        let path = selected.join(&record.name);
        match fs::symlink_metadata(&path) {
            Ok(meta)
                if meta.is_file()
                    && !meta.file_type().is_symlink()
                    && record.created.is_some()
                    && creation(&meta) == record.created =>
            {
                // One exact, recorded filename in this selected directory; no recursion or wildcards.
                fs::remove_file(&path)?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => keep.push(record),
        }
    }
    records.files = keep;
    write(root, &records)
}
pub struct PartialFile {
    saved: bool,
    root: PathBuf,
    path: PathBuf,
    id: String,
}
impl PartialFile {
    pub fn register(root: &Path, path: &Path, id: &str) -> NativeResult<Self> {
        native_io::validate_id(id)?;
        let parent = fs::canonicalize(path.parent().ok_or_else(invalid)?)?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(invalid)?
            .to_string();
        if !name.starts_with(&format!(".auditorium-{id}-")) || !name.ends_with(".partial") {
            return Err(invalid());
        }
        let mut records = read(root)?;
        records.files.push(Record {
            id: id.into(),
            parent,
            name,
            created: creation(&fs::symlink_metadata(path)?),
        });
        // Keep bookkeeping bounded. Unrecognized or older files are always left intact.
        if records.files.len() > 64 {
            records.files.remove(0);
        }
        while records.files.len() > 1 && serde_json::to_vec(&records)?.len() > 128 * 1024 {
            records.files.remove(0);
        }
        write(root, &records)?;
        Ok(Self {
            saved: false,
            root: root.into(),
            path: path.into(),
            id: id.into(),
        })
    }
    pub fn mark_saved(&mut self) {
        self.saved = true;
    }
}
impl Drop for PartialFile {
    fn drop(&mut self) {
        // NamedTempFile drops first. If deletion failed, retain the record for the next export.
        if !self.saved && !matches!(self.path.try_exists(), Ok(false)) {
            return;
        }
        if let Ok(mut records) = read(&self.root) {
            records.files.retain(|r| r.id != self.id);
            let _ = write(&self.root, &records);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_recorded_partials_in_the_selected_folder_are_removed() {
        let root = tempfile::tempdir().unwrap();
        let selected = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let own = selected
            .path()
            .join(format!(".auditorium-{id}-example.partial"));
        fs::write(&own, b"interrupted").unwrap();
        let guard = PartialFile::register(root.path(), &own, &id).unwrap();
        std::mem::forget(guard);
        let backup = selected.path().join("collection.auditorium");
        fs::write(&backup, b"previous backup").unwrap();
        let foreign = selected.path().join(".auditorium-foreign.partial");
        fs::write(&foreign, b"unrelated").unwrap();
        clean_selected(root.path(), other.path()).unwrap();
        assert!(own.exists());
        clean_selected(root.path(), selected.path()).unwrap();
        assert!(!own.exists());
        assert_eq!(fs::read(backup).unwrap(), b"previous backup");
        assert_eq!(fs::read(foreign).unwrap(), b"unrelated");
    }
    #[test]
    fn corrupt_records_are_preserved_and_cannot_name_files_outside_the_folder() {
        let root = tempfile::tempdir().unwrap();
        let selected = tempfile::tempdir().unwrap();
        let path = root.path().join("backup-transfers.json");
        let raw=serde_json::json!({"version":1,"files":[{"id":uuid::Uuid::new_v4().to_string(),"parent":selected.path(),"name":"../unrelated","created":null}]}).to_string();
        fs::write(&path, &raw).unwrap();
        assert!(clean_selected(root.path(), selected.path()).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), raw);
    }
}
