use crate::{
    media::{self, Media},
    native_io::Cancellation,
};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};
use tauri::http::{Request, Response};

pub const MAX_RANGE_BYTES: u64 = 1024 * 1024;
const MAX_READERS: usize = 4;

#[derive(Clone)]
struct Lease {
    token: String,
    media: Media,
    cancel: Cancellation,
}

#[derive(Default)]
pub struct Playback {
    lease: Mutex<Option<Lease>>,
    readers: Arc<AtomicUsize>,
}

pub struct ReaderSlot(Arc<AtomicUsize>);
impl Drop for ReaderSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

impl Playback {
    pub fn grant(&self, media: Media) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        if let Ok(mut lease) = self.lease.lock() {
            if let Some(old) = lease.take() {
                old.cancel.cancel();
            }
            *lease = Some(Lease {
                token: token.clone(),
                media,
                cancel: Cancellation::default(),
            });
        }
        token
    }
    pub fn release(&self, token: &str) {
        if let Ok(mut lease) = self.lease.lock()
            && lease.as_ref().is_some_and(|lease| lease.token == token)
            && let Some(old) = lease.take()
        {
            old.cancel.cancel();
        }
    }
    pub fn try_reader(&self) -> Option<ReaderSlot> {
        self.readers
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < MAX_READERS).then_some(count + 1)
            })
            .ok()
            .map(|_| ReaderSlot(Arc::clone(&self.readers)))
    }
    pub fn serve(&self, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let origin = request
            .headers()
            .get("Origin")
            .and_then(|value| value.to_str().ok());
        let allowed = |value: &str| {
            [
                "http://tauri.localhost",
                "https://tauri.localhost",
                "tauri://localhost",
            ]
            .contains(&value)
                || (cfg!(debug_assertions) && value == "http://127.0.0.1:5312")
        };
        if origin.is_some_and(|origin| !allowed(origin)) {
            return reply(
                403,
                b"Origin not allowed".to_vec(),
                "text/plain",
                "http://tauri.localhost",
            );
        }
        let origin = origin.unwrap_or("http://tauri.localhost");
        if request.method() == "OPTIONS" {
            let mut response = reply(204, vec![], "text/plain", origin);
            response.headers_mut().insert(
                "Access-Control-Allow-Methods",
                "GET, HEAD, OPTIONS".parse().expect("static header"),
            );
            response.headers_mut().insert(
                "Access-Control-Allow-Headers",
                "Range".parse().expect("static header"),
            );
            return response;
        }
        let Some(lease) = self
            .lease
            .lock()
            .ok()
            .and_then(|lease| lease.clone())
            .filter(|lease| request.uri().path().trim_start_matches('/') == lease.token)
        else {
            return reply(410, vec![], "text/plain", origin);
        };
        if lease.cancel.check().is_err() {
            return reply(410, vec![], "text/plain", origin);
        }
        let Ok(mut file) = File::open(&lease.media.path) else {
            return reply(404, vec![], "text/plain", origin);
        };
        let Ok(meta) = file.metadata() else {
            return reply(404, vec![], "text/plain", origin);
        };
        if meta.len() != lease.media.size
            || media::modified(&meta).ok().as_ref() != Some(&lease.media.modified)
        {
            return reply(409, vec![], "text/plain", origin);
        }
        if request.method() == "HEAD" {
            let mut response = reply(200, vec![], &lease.media.mime, origin);
            response
                .headers_mut()
                .insert("Content-Length", lease.media.size.into());
            return response;
        }
        if request.method() != "GET" {
            return reply(405, vec![], "text/plain", origin);
        }
        let range = request
            .headers()
            .get("Range")
            .and_then(|range| range.to_str().ok());
        let (start, end) = match byte_range(range, lease.media.size) {
            Some(range) => range,
            None => {
                let mut response = reply(416, vec![], "text/plain", origin);
                if let Ok(value) = format!("bytes */{}", lease.media.size).parse() {
                    response.headers_mut().insert("Content-Range", value);
                }
                return response;
            }
        };
        let mut body = Vec::with_capacity((end - start + 1) as usize);
        if file.seek(SeekFrom::Start(start)).is_err()
            || file.take(end - start + 1).read_to_end(&mut body).is_err()
            || body.len() as u64 != end - start + 1
        {
            return reply(409, vec![], "text/plain", origin);
        }
        if lease.cancel.check().is_err() {
            return reply(410, vec![], "text/plain", origin);
        }
        let partial = range.is_some();
        let mut response = reply(
            if partial { 206 } else { 200 },
            body,
            &lease.media.mime,
            origin,
        );
        if partial && let Ok(value) = format!("bytes {start}-{end}/{}", lease.media.size).parse() {
            response.headers_mut().insert("Content-Range", value);
        }
        response
    }
}

fn reply(status: u16, body: Vec<u8>, mime: &str, origin: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Content-Length", body.len())
        .header("Accept-Ranges", "bytes")
        .header("Access-Control-Allow-Origin", origin)
        .header(
            "Access-Control-Expose-Headers",
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Vary", "Origin")
        .body(body)
        .unwrap_or_else(|_| Response::new(vec![]))
}

fn byte_range(header: Option<&str>, size: u64) -> Option<(u64, u64)> {
    if size == 0 {
        return None;
    }
    let Some(header) = header else {
        return (size <= MAX_RANGE_BYTES).then_some((0, size - 1));
    };
    let parts = header.strip_prefix("bytes=")?;
    if parts.contains(',') {
        return None;
    }
    let (start, end) = parts.split_once('-')?;
    if start.is_empty() {
        let count = end.parse::<u64>().ok()?.min(size).min(MAX_RANGE_BYTES);
        return (count > 0).then_some((size - count, size - 1));
    }
    let start = start.parse::<u64>().ok()?;
    if start >= size {
        return None;
    }
    let end = if end.is_empty() {
        size - 1
    } else {
        end.parse::<u64>().ok()?.min(size - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end.min(start.saturating_add(MAX_RANGE_BYTES - 1))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{media::MediaStore, native_io::Cancellation};
    use std::fs;
    #[test]
    fn large_audio_is_bounded_even_when_the_client_omits_a_range() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("large.wav");
        let mut header = vec![0; 44];
        header[..4].copy_from_slice(b"RIFF");
        header[8..12].copy_from_slice(b"WAVE");
        fs::write(&source, header).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&source)
            .unwrap()
            .set_len(129 * 1024 * 1024)
            .unwrap();
        let store = MediaStore::open(root.path().join("data")).unwrap();
        let media = store
            .add_paths(
                "00000000-0000-4000-8000-000000000001:2026-12-06T00:00:00Z",
                "00000000-0000-4000-8000-000000000002",
                &[source],
                &Cancellation::default(),
                |_, _, _, _, _| {},
            )
            .unwrap()
            .remove(0);
        let playback = Playback::default();
        let token = playback.grant(media);
        let uri = format!("http://auditorium-media.localhost/{token}");
        let response = playback.serve(
            Request::builder()
                .uri(&uri)
                .header("Range", "bytes=0-")
                .body(vec![])
                .unwrap(),
        );
        assert_eq!(response.status(), 206);
        assert_eq!(response.body().len() as u64, MAX_RANGE_BYTES);
        assert!(
            response.headers()["Content-Range"]
                .to_str()
                .unwrap()
                .ends_with("/135266304")
        );
        assert_eq!(
            playback
                .serve(Request::builder().uri(&uri).body(vec![]).unwrap())
                .status(),
            416
        );
        assert_eq!(
            playback
                .serve(
                    Request::builder()
                        .uri(&uri)
                        .header("Origin", "https://example.com")
                        .header("Range", "bytes=0-1")
                        .body(vec![])
                        .unwrap()
                )
                .status(),
            403
        );
        playback.release(&token);
        assert_eq!(
            playback
                .serve(
                    Request::builder()
                        .uri(&uri)
                        .header("Range", "bytes=0-1")
                        .body(vec![])
                        .unwrap()
                )
                .status(),
            410
        );
    }
    #[test]
    fn ranges_and_parallel_reads_have_fixed_limits() {
        assert_eq!(byte_range(Some("bytes=5-8"), 20), Some((5, 8)));
        assert_eq!(byte_range(Some("bytes=-5"), 20), Some((15, 19)));
        for value in [
            "bytes=30-",
            "bytes=8-5",
            "bytes=0-1,5-6",
            "none",
            "bytes=-0",
        ] {
            assert!(byte_range(Some(value), 20).is_none());
        }
        let playback = Playback::default();
        let guards = (0..MAX_READERS)
            .map(|_| playback.try_reader().unwrap())
            .collect::<Vec<_>>();
        assert!(playback.try_reader().is_none());
        drop(guards);
        assert!(playback.try_reader().is_some());
    }
}
