use crate::native_error::{NativeError, NativeResult};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

pub const IO_CHUNK: usize = 256 * 1024;
pub const MAX_LIBRARY_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_DESIGN_BYTES: u64 = 4 * 1024 * 1024;
pub const MAX_MANIFEST_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_NATIVE_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024 * 1024;

#[derive(Clone, Default)]
pub struct Cancellation(pub Arc<AtomicBool>);

impl Cancellation {
    pub fn check(&self) -> NativeResult<()> {
        if self.0.load(Ordering::Acquire) {
            Err(NativeError::cancelled())
        } else {
            Ok(())
        }
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
}

pub async fn cancellable<F: std::future::Future>(
    future: F,
    cancel: &Cancellation,
) -> NativeResult<F::Output> {
    let mut future = std::pin::pin!(future);
    loop {
        cancel.check()?;
        if let Ok(result) =
            tokio::time::timeout(std::time::Duration::from_millis(100), &mut future).await
        {
            cancel.check()?;
            return Ok(result);
        }
    }
}

pub fn digest(bytes: &[u8]) -> String {
    hex(Sha256::digest(bytes).as_slice())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// One fixed buffer for audio and archives, independent of the file size.
pub fn stream_hash(
    reader: &mut impl Read,
    writer: &mut impl Write,
    expected_size: u64,
    cancel: &Cancellation,
    mut progress: impl FnMut(u64),
) -> NativeResult<String> {
    if expected_size > MAX_NATIVE_FILE_BYTES {
        return Err(NativeError::new(
            "limit",
            "El archivo supera el tamaño admitido.",
        ));
    }
    let mut bytes = vec![0_u8; IO_CHUNK];
    let mut total = 0_u64;
    let mut hash = Sha256::new();
    loop {
        cancel.check()?;
        let count = reader.read(&mut bytes)?;
        if count == 0 {
            break;
        }
        total = total
            .checked_add(count as u64)
            .ok_or_else(|| NativeError::new("limit", "El archivo es demasiado grande."))?;
        if total > expected_size {
            return Err(NativeError::new(
                "changed",
                "El archivo cambió durante la lectura. Vuelve a seleccionarlo.",
            ));
        }
        hash.update(&bytes[..count]);
        writer.write_all(&bytes[..count])?;
        progress(total);
    }
    if total != expected_size {
        return Err(NativeError::new(
            "changed",
            "El archivo está incompleto o cambió durante la lectura.",
        ));
    }
    cancel.check()?;
    Ok(hex(hash.finalize().as_slice()))
}

pub fn read_small(path: &Path, max: u64) -> NativeResult<Vec<u8>> {
    let file = File::open(path)?;
    if file.metadata()?.len() > max {
        return Err(NativeError::new(
            "limit",
            "El archivo de datos supera el tamaño admitido.",
        ));
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(NativeError::new(
            "limit",
            "El archivo cambió o supera el tamaño admitido.",
        ));
    }
    Ok(bytes)
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> NativeResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| NativeError::new("path", "Elige una carpeta para guardar el archivo."))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::Builder::new()
        .prefix(".auditorium-")
        .suffix(".partial")
        .tempfile_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)
        .map_err(|error| NativeError::from(error.error))?;
    Ok(())
}

pub fn validate_scope(scope: &str) -> NativeResult<()> {
    let valid = scope.len() <= 150
        && scope
            .split_once(':')
            .is_some_and(|(id, created)| uuid::Uuid::parse_str(id).is_ok() && !created.is_empty())
        && !scope.chars().any(char::is_control);
    if valid {
        Ok(())
    } else {
        Err(NativeError::new(
            "scope",
            "La biblioteca cambió. Vuelve a abrir el álbum.",
        ))
    }
}

pub fn validate_id(id: &str) -> NativeResult<()> {
    uuid::Uuid::parse_str(id).map(|_| ()).map_err(|_| {
        NativeError::new(
            "reference",
            "No encontramos el álbum o archivo seleccionado.",
        )
    })
}

pub fn audio_mime(header: &[u8]) -> Option<&'static str> {
    if header.starts_with(b"RIFF") && header.get(8..12) == Some(b"WAVE") {
        Some("audio/wav")
    } else if header.starts_with(b"fLaC") {
        Some("audio/flac")
    } else if header.starts_with(b"OggS") {
        Some("audio/ogg")
    } else if header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        Some("audio/webm")
    } else if header.get(4..8) == Some(b"ftyp") {
        Some("audio/mp4")
    } else if header.len() >= 2 && header[0] == 0xff && header[1] & 0xf6 == 0xf0 {
        Some("audio/aac")
    } else if header.starts_with(b"ID3")
        || (header.len() >= 2 && header[0] == 0xff && header[1] & 0xe0 == 0xe0)
    {
        Some("audio/mpeg")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Cursor};

    #[test]
    fn stream_is_bounded_and_hashes_all_bytes() {
        struct Source {
            remaining: u64,
            largest_request: usize,
        }
        impl Read for Source {
            fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
                self.largest_request = self.largest_request.max(bytes.len());
                let count = self.remaining.min(bytes.len() as u64) as usize;
                bytes[..count].fill(7);
                self.remaining -= count as u64;
                Ok(count)
            }
        }
        let size = 64 * 1024 * 1024;
        let mut source = Source {
            remaining: size,
            largest_request: 0,
        };
        let mut expected = Sha256::new();
        for _ in 0..256 {
            expected.update(vec![7_u8; IO_CHUNK]);
        }
        let actual = stream_hash(
            &mut source,
            &mut io::sink(),
            size,
            &Cancellation::default(),
            |_| {},
        )
        .unwrap();
        assert_eq!(actual, hex(expected.finalize().as_slice()));
        assert!(source.largest_request <= IO_CHUNK);
    }

    #[test]
    fn cancellation_and_changed_sources_stop_before_commit() {
        let cancel = Cancellation::default();
        let data = vec![1; IO_CHUNK * 3];
        let mut written = Vec::new();
        let error = stream_hash(
            &mut Cursor::new(&data),
            &mut written,
            data.len() as u64,
            &cancel,
            |_| cancel.cancel(),
        )
        .unwrap_err();
        assert_eq!(error.code, "cancelled");
        assert_eq!(written.len(), IO_CHUNK);
        assert!(
            stream_hash(
                &mut Cursor::new([1, 2]),
                &mut io::sink(),
                1,
                &Cancellation::default(),
                |_| {}
            )
            .is_err()
        );
        assert!(
            stream_hash(
                &mut Cursor::new([1]),
                &mut io::sink(),
                2,
                &Cancellation::default(),
                |_| {}
            )
            .is_err()
        );
    }

    #[test]
    fn atomic_replacement_and_size_limits_preserve_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.json");
        atomic_write(&path, b"previous").unwrap();
        atomic_write(&path, b"next").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"next");
        assert!(read_small(&path, 2).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
