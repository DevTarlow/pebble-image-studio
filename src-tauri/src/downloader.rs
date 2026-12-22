use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::header::{CONTENT_RANGE, RANGE};
use reqwest::{Client, StatusCode};
use sha2::{Digest, Sha256};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;

const MAX_ATTEMPTS: u32 = 3;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
const HASH_BUFFER_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadPhase {
    Downloading,
    Verifying,
    Retrying,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadProgress {
    pub phase: DownloadPhase,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bytes_per_second: u64,
    pub eta_seconds: Option<u64>,
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadError {
    #[error("The download request failed.")]
    Request(#[source] reqwest::Error),
    #[error("We couldn't write the model file.")]
    File(#[source] std::io::Error),
    #[error("The server returned HTTP {0}.")]
    HttpStatus(u16),
    #[error("The server didn't accept the resume request.")]
    RangeRejected,
    #[error("The server sent a different file size than the model manifest expects.")]
    SizeMismatch { expected: u64, actual: u64 },
    #[error("The download ended before the entire file arrived.")]
    Incomplete { expected: u64, received: u64 },
    #[error("The downloaded file did not match its SHA-256 checksum.")]
    ChecksumMismatch,
    #[error("The checksum check did not finish.")]
    HashTaskFailed,
    #[error("The download was paused.")]
    Cancelled,
}

impl From<reqwest::Error> for DownloadError {
    fn from(error: reqwest::Error) -> Self {
        Self::Request(error)
    }
}

impl From<std::io::Error> for DownloadError {
    fn from(error: std::io::Error) -> Self {
        Self::File(error)
    }
}

impl DownloadError {
    fn is_retryable(&self) -> bool {
        match self {
            Self::Request(_) | Self::RangeRejected => true,
            Self::HttpStatus(status) => {
                matches!(status, 408 | 425 | 429 | 500..=599)
            }
            Self::Incomplete { .. } => true,
            Self::File(_)
            | Self::SizeMismatch { .. }
            | Self::ChecksumMismatch
            | Self::HashTaskFailed
            | Self::Cancelled => false,
        }
    }
}

/// Download one model into `part_path`, resume it with HTTP Range when bytes
/// already exist, verify its SHA-256, and only then move it to `destination`.
///
/// Transient network failures are retried with the bytes already on disk. A
/// checksum mismatch removes the partial file so the next click starts clean.
pub async fn download_and_verify<F>(
    client: &Client,
    url: &str,
    part_path: &Path,
    destination: &Path,
    expected_size: u64,
    expected_sha256: &str,
    cancel_requested: Option<&AtomicBool>,
    progress: &F,
) -> Result<(), DownloadError>
where
    F: Fn(DownloadProgress) + Sync,
{
    let mut attempt = 0;

    loop {
        if is_cancelled(cancel_requested) {
            return Err(DownloadError::Cancelled);
        }

        if attempt > 0 {
            let downloaded = file_len(part_path).await.unwrap_or(0).min(expected_size);
            progress(DownloadProgress {
                phase: DownloadPhase::Retrying,
                downloaded_bytes: downloaded,
                total_bytes: expected_size,
                speed_bytes_per_second: 0,
                eta_seconds: None,
            });
            tokio::time::sleep(Duration::from_secs(1 << (attempt - 1))).await;
            if is_cancelled(cancel_requested) {
                return Err(DownloadError::Cancelled);
            }
        }

        match ensure_part_complete(
            client,
            url,
            part_path,
            expected_size,
            cancel_requested,
            progress,
        )
        .await
        {
            Ok(()) => {
                if is_cancelled(cancel_requested) {
                    return Err(DownloadError::Cancelled);
                }
                progress(DownloadProgress {
                    phase: DownloadPhase::Verifying,
                    downloaded_bytes: expected_size,
                    total_bytes: expected_size,
                    speed_bytes_per_second: 0,
                    eta_seconds: None,
                });

                if !verify_sha256(part_path, expected_sha256).await? {
                    let _ = fs::remove_file(part_path).await;
                    return Err(DownloadError::ChecksumMismatch);
                }

                replace_file(part_path, destination).await?;
                return Ok(());
            }
            Err(error) if error.is_retryable() && attempt + 1 < MAX_ATTEMPTS => {
                attempt += 1;
            }
            Err(error) => return Err(error),
        }
    }
}

fn is_cancelled(cancel_requested: Option<&AtomicBool>) -> bool {
    cancel_requested.is_some_and(|flag| flag.load(Ordering::Acquire))
}

async fn ensure_part_complete<F>(
    client: &Client,
    url: &str,
    part_path: &Path,
    expected_size: u64,
    cancel_requested: Option<&AtomicBool>,
    progress: &F,
) -> Result<(), DownloadError>
where
    F: Fn(DownloadProgress) + Sync,
{
    let mut part_len = file_len(part_path).await?;

    if part_len > expected_size {
        fs::remove_file(part_path).await?;
        part_len = 0;
    }

    if part_len == expected_size {
        return Ok(());
    }

    let mut request = client.get(url);
    if part_len > 0 {
        request = request.header(RANGE, format!("bytes={part_len}-"));
    }

    let response = request.send().await?;
    let status = response.status();
    let content_length = response.content_length();
    let content_range = response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(parse_content_range);

    let (mut file, mut downloaded) = match status {
        StatusCode::PARTIAL_CONTENT => {
            let Some((start, _end, total)) = content_range else {
                return Err(DownloadError::RangeRejected);
            };
            if start != part_len || total != expected_size {
                return Err(DownloadError::RangeRejected);
            }

            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(part_path)
                .await?;
            (file, part_len)
        }
        StatusCode::OK => {
            // The server ignored our Range request. Start that file over.
            let file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(part_path)
                .await?;
            (file, 0)
        }
        StatusCode::RANGE_NOT_SATISFIABLE => {
            let _ = fs::remove_file(part_path).await;
            return Err(DownloadError::RangeRejected);
        }
        status => return Err(DownloadError::HttpStatus(status.as_u16())),
    };

    if let Some(length) = content_length {
        let expected_transfer = expected_size.saturating_sub(downloaded);
        if length != expected_transfer {
            return Err(DownloadError::SizeMismatch {
                expected: expected_transfer,
                actual: length,
            });
        }
    }

    let transfer_started_at = Instant::now();
    let downloaded_at_attempt_start = downloaded;
    let mut last_progress_at = Instant::now();
    let mut stream = response.bytes_stream();

    while let Some(chunk) = stream.next().await {
        if is_cancelled(cancel_requested) {
            let _ = file.flush().await;
            return Err(DownloadError::Cancelled);
        }
        let chunk = chunk?;
        let chunk_len = chunk.len() as u64;

        if downloaded.saturating_add(chunk_len) > expected_size {
            let _ = file.flush().await;
            drop(file);
            let _ = fs::remove_file(part_path).await;
            return Err(DownloadError::SizeMismatch {
                expected: expected_size,
                actual: downloaded.saturating_add(chunk_len),
            });
        }

        file.write_all(&chunk).await?;
        downloaded += chunk_len;

        if last_progress_at.elapsed() >= PROGRESS_INTERVAL {
            progress(download_progress(
                DownloadPhase::Downloading,
                downloaded,
                downloaded_at_attempt_start,
                expected_size,
                transfer_started_at,
            ));
            last_progress_at = Instant::now();
        }
    }

    file.flush().await?;

    if downloaded != expected_size {
        return Err(DownloadError::Incomplete {
            expected: expected_size,
            received: downloaded,
        });
    }

    progress(download_progress(
        DownloadPhase::Downloading,
        downloaded,
        downloaded_at_attempt_start,
        expected_size,
        transfer_started_at,
    ));
    Ok(())
}

fn download_progress(
    phase: DownloadPhase,
    downloaded: u64,
    downloaded_at_attempt_start: u64,
    total: u64,
    started_at: Instant,
) -> DownloadProgress {
    let transferred = downloaded.saturating_sub(downloaded_at_attempt_start);
    let elapsed = started_at.elapsed().as_secs_f64();
    let speed_bytes_per_second = if elapsed > 0.0 {
        (transferred as f64 / elapsed) as u64
    } else {
        0
    };
    let remaining = total.saturating_sub(downloaded);
    let eta_seconds = if speed_bytes_per_second > 0 && remaining > 0 {
        Some(remaining / speed_bytes_per_second)
    } else if remaining == 0 {
        Some(0)
    } else {
        None
    };

    DownloadProgress {
        phase,
        downloaded_bytes: downloaded,
        total_bytes: total,
        speed_bytes_per_second,
        eta_seconds,
    }
}

fn parse_content_range(value: &str) -> Option<(u64, u64, u64)> {
    let value = value.strip_prefix("bytes ")?;
    let (range, total) = value.split_once('/')?;
    let (start, end) = range.split_once('-')?;

    Some((start.parse().ok()?, end.parse().ok()?, total.parse().ok()?))
}

async fn file_len(path: &Path) -> Result<u64, DownloadError> {
    match fs::metadata(path).await {
        Ok(metadata) => Ok(metadata.len()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(DownloadError::File(error)),
    }
}

async fn replace_file(part_path: &Path, destination: &Path) -> Result<(), DownloadError> {
    match fs::rename(part_path, destination).await {
        Ok(()) => Ok(()),
        Err(error) => {
            if destination.exists() {
                fs::remove_file(destination).await?;
                fs::rename(part_path, destination)
                    .await
                    .map_err(DownloadError::File)
            } else {
                Err(DownloadError::File(error))
            }
        }
    }
}

pub async fn verify_sha256(path: &Path, expected_sha256: &str) -> Result<bool, DownloadError> {
    let path = path.to_path_buf();
    let expected = expected_sha256.to_ascii_lowercase();

    tokio::task::spawn_blocking(move || -> Result<bool, DownloadError> {
        let mut file = std::fs::File::open(path)?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; HASH_BUFFER_BYTES];

        loop {
            let bytes_read = file.read(&mut buffer)?;
            if bytes_read == 0 {
                break;
            }
            hasher.update(&buffer[..bytes_read]);
        }

        Ok(hex::encode(hasher.finalize()).eq_ignore_ascii_case(&expected))
    })
    .await
    .map_err(|_| DownloadError::HashTaskFailed)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::sync::{Arc, Mutex};
    use std::thread;

    use tempfile::tempdir;

    fn test_body() -> Vec<u8> {
        (0..100_000u32).map(|index| (index % 251) as u8).collect()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        hex::encode(hasher.finalize())
    }

    struct TestServer {
        url: String,
        range_seen: mpsc::Receiver<Option<u64>>,
        _handle: thread::JoinHandle<()>,
    }

    impl TestServer {
        fn spawn(body: Vec<u8>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind test server");
            let address = listener.local_addr().expect("test server address");
            let (range_sender, range_seen) = mpsc::channel();

            let handle = thread::spawn(move || {
                let (stream, _) = listener.accept().expect("accept download request");
                serve_download(stream, &body, &range_sender);
            });

            Self {
                url: format!("http://{address}/model.gguf"),
                range_seen,
                _handle: handle,
            }
        }

        fn range_requested(&self) -> Option<Option<u64>> {
            self.range_seen.try_recv().ok()
        }
    }

    fn serve_download(stream: TcpStream, body: &[u8], range_sender: &mpsc::Sender<Option<u64>>) {
        let mut reader = BufReader::new(stream.try_clone().expect("clone stream"));
        let mut request_line = String::new();
        reader
            .read_line(&mut request_line)
            .expect("read request line");
        let mut range_start = None;

        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).expect("read request header") == 0 || line == "\r\n" {
                break;
            }

            if let Some(value) = line
                .to_ascii_lowercase()
                .strip_prefix("range: bytes=")
                .and_then(|value| value.trim().strip_suffix('-'))
            {
                range_start = value.parse::<u64>().ok();
            }
        }

        let _ = range_sender.send(range_start);
        let mut writer = stream;

        match range_start {
            Some(start) if start > 0 && start < body.len() as u64 => {
                let start = start as usize;
                let remaining = &body[start..];
                let response = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                    remaining.len(),
                    start,
                    body.len() - 1,
                    body.len()
                );
                writer
                    .write_all(response.as_bytes())
                    .expect("write 206 headers");
                writer.write_all(remaining).expect("write 206 body");
            }
            Some(_) => {
                writer
                    .write_all(
                        b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .expect("write 416 response");
            }
            None => {
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                writer
                    .write_all(response.as_bytes())
                    .expect("write 200 headers");
                writer.write_all(body).expect("write 200 body");
            }
        }
    }

    fn client() -> Client {
        Client::builder()
            .user_agent("PebbleImageStudio-Test/0.1")
            .build()
            .expect("HTTP client")
    }

    #[tokio::test]
    async fn resumes_with_http_range_and_verifies_the_file() {
        let body = test_body();
        let expected_sha = sha256_hex(&body);
        let server = TestServer::spawn(body.clone());
        let temporary = tempdir().expect("temporary directory");
        let part_path = temporary.path().join("model.gguf.part");
        let destination = temporary.path().join("model.gguf");
        let prefix_len = 41_000;
        fs::write(&part_path, &body[..prefix_len])
            .await
            .expect("seed partial file");

        let phases = Arc::new(Mutex::new(Vec::new()));
        let phases_for_callback = Arc::clone(&phases);
        let progress = move |update: DownloadProgress| {
            phases_for_callback
                .lock()
                .expect("progress lock")
                .push(update.phase);
        };

        download_and_verify(
            &client(),
            &server.url,
            &part_path,
            &destination,
            body.len() as u64,
            &expected_sha,
            None,
            &progress,
        )
        .await
        .expect("resumable download succeeds");

        assert_eq!(server.range_requested(), Some(Some(prefix_len as u64)));
        assert_eq!(
            fs::read(&destination).await.expect("read destination"),
            body
        );
        assert!(!part_path.exists());
        let phases = phases.lock().expect("phases lock").clone();
        assert!(phases.contains(&DownloadPhase::Verifying));
    }

    #[tokio::test]
    async fn starts_over_when_the_server_ignores_range() {
        let body = test_body();
        let expected_sha = sha256_hex(&body);
        let server = TestServer::spawn(body.clone());
        let temporary = tempdir().expect("temporary directory");
        let part_path = temporary.path().join("model.gguf.part");
        let destination = temporary.path().join("model.gguf");
        fs::write(&part_path, &body[..1234])
            .await
            .expect("seed partial file");

        download_and_verify(
            &client(),
            &server.url,
            &part_path,
            &destination,
            body.len() as u64,
            &expected_sha,
            None,
            &|_| {},
        )
        .await
        .expect("download succeeds");

        assert_eq!(
            fs::read(&destination).await.expect("read destination"),
            body
        );
    }

    #[tokio::test]
    async fn discards_a_file_with_the_wrong_checksum() {
        let body = test_body();
        let server = TestServer::spawn(body.clone());
        let temporary = tempdir().expect("temporary directory");
        let part_path = temporary.path().join("model.gguf.part");
        let destination = temporary.path().join("model.gguf");

        let error = download_and_verify(
            &client(),
            &server.url,
            &part_path,
            &destination,
            body.len() as u64,
            &"0".repeat(64),
            None,
            &|_| {},
        )
        .await
        .expect_err("wrong checksum must fail");

        assert!(matches!(error, DownloadError::ChecksumMismatch));
        assert!(!part_path.exists());
        assert!(!destination.exists());
    }

    #[tokio::test]
    async fn verifies_an_already_complete_partial_without_network() {
        let body = test_body();
        let expected_sha = sha256_hex(&body);
        let temporary = tempdir().expect("temporary directory");
        let part_path = temporary.path().join("model.gguf.part");
        let destination = temporary.path().join("model.gguf");
        fs::write(&part_path, &body)
            .await
            .expect("seed complete file");

        download_and_verify(
            &client(),
            "http://127.0.0.1:1/unreachable",
            &part_path,
            &destination,
            body.len() as u64,
            &expected_sha,
            None,
            &|_| {},
        )
        .await
        .expect("complete file is verified locally");

        assert_eq!(
            fs::read(&destination).await.expect("read destination"),
            body
        );
        assert!(!part_path.exists());
    }
}
