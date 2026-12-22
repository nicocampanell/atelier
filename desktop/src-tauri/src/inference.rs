use std::{io::{BufRead, BufReader, Write}, path::{Path, PathBuf}, process::{Child, ChildStdin, Command, Stdio}, sync::{atomic::{AtomicU64, Ordering}, mpsc, Mutex}, time::Duration};
use serde::{Deserialize, Serialize};
use tauri::Manager;

const MAX_REQUEST: usize = 45 * 1024 * 1024;
const MAX_RESULT: usize = 2 * 1024 * 1024;
const UNAVAILABLE: &str = "Local inference unavailable";
// The worker never needs the network. macOS enforces that, whatever the model library does.
const SANDBOX: &str = "(version 1)(allow default)(deny network*)";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Image, Link, Note, Video }

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Frame { bytes: Vec<u8>, timestamp: f64 }

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Video {
    frames: Vec<Frame>,
    duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    samples: Option<Vec<f32>>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    /// Deletes this account's index. Handled here; the worker never sees it.
    Clear {},
    Reconcile { ids: Vec<String> },
    Search {
        query: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<Kind>,
    },
    Index {
        id: String,
        kind: Kind,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        bytes: Option<Vec<u8>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        video: Option<Video>,
    },
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("u-").is_some_and(|rest| (1..=90).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

// Limits mirror local-inference.cjs; lengths are UTF-16 units, as the renderer counts them.
fn valid(request: &Request) -> bool {
    match request {
        Request::Clear {} => true,
        Request::Reconcile { ids } => ids.len() <= 100_000 && ids.iter().all(|id| valid_id(id)),
        Request::Search { query, .. } => query.encode_utf16().count() <= 1024,
        Request::Index { id, kind, text, bytes, video } => valid_id(id)
            && text.encode_utf16().count() <= 8192
            && bytes.as_ref().is_none_or(|b| b.len() <= 25 * 1024 * 1024)
            && video.as_ref().is_none_or(|v| matches!(kind, Kind::Video)
                && v.duration.is_finite() && v.duration > 0.
                && (1..=6).contains(&v.frames.len())
                && v.frames.iter().all(|f| f.bytes.len() <= 1024 * 1024 && f.timestamp >= 0. && f.timestamp <= v.duration)
                && v.samples.as_ref().is_none_or(|s| s.len() <= 480_000)),
    }
}

/// Exactly a hyphenated UUID. It names a directory, so nothing else may pass.
fn valid_account(id: &str) -> bool {
    id.len() == 36 && id.chars().enumerate().all(|(i, c)| {
        if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() }
    })
}

/// What runs the worker. A bundle uses only what it ships; a dev build uses the source tree.
struct Runtime { node: PathBuf, script: PathBuf }

#[cfg(feature = "bundled")]
fn runtime(app: &tauri::AppHandle) -> Result<Runtime, String> {
    let exe = std::env::current_exe().map_err(|_| UNAVAILABLE)?;
    Ok(Runtime {
        node: exe.parent().ok_or(UNAVAILABLE)?.join("node"),
        script: app.path().resource_dir().map_err(|_| UNAVAILABLE)?.join("worker/local-inference.cjs"),
    })
}

#[cfg(not(feature = "bundled"))]
fn runtime(_: &tauri::AppHandle) -> Result<Runtime, String> {
    Ok(Runtime { node: "node".into(), script: Path::new(env!("CARGO_MANIFEST_DIR")).join("../local-inference.cjs") })
}

struct Worker { user: String, child: Child, input: ChildStdin, output: mpsc::Receiver<String> }
impl Drop for Worker {
    fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
}
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);
/// Counts index deletions, so a request queued before one cannot recreate the index after it.
static CLEARS: AtomicU64 = AtomicU64::new(0);

fn spawn(user: &str, dir: &Path, runtime: &Runtime) -> Result<Worker, String> {
    std::fs::create_dir_all(dir).map_err(|_| "Local storage unavailable")?;
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.args(["-p", SANDBOX]).arg(&runtime.node).arg(&runtime.script).arg(dir.join("index.sqlite"));
    // NODE_OPTIONS and friends must not reach the shipped runtime. HOME locates the model cache.
    #[cfg(feature = "bundled")]
    {
        command.env_clear();
        for name in ["HOME", "TMPDIR"] {
            if let Some(value) = std::env::var_os(name) { command.env(name, value); }
        }
    }
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|_| UNAVAILABLE)?;
    let input = child.stdin.take().ok_or(UNAVAILABLE)?;
    let stdout = BufReader::new(child.stdout.take().ok_or(UNAVAILABLE)?);
    let (send, output) = mpsc::channel();
    std::thread::spawn(move || for line in stdout.lines().map_while(Result::ok) {
        if send.send(line).is_err() { break; }
    });
    Ok(Worker { user: user.into(), child, input, output })
}

fn clear(dir: &Path) -> Result<(), String> {
    let mut guard = WORKER.lock().map_err(|_| "Local storage unavailable")?;
    CLEARS.fetch_add(1, Ordering::SeqCst);
    *guard = None; // Kills the worker, closing the database before it is deleted.
    match std::fs::remove_dir_all(dir) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err("Local storage unavailable".into()),
        _ => Ok(()),
    }
}

fn exchange(user: &str, dir: &Path, runtime: &Runtime, clears: u64, payload: &[u8]) -> Result<String, String> {
    let mut guard = WORKER.lock().map_err(|_| UNAVAILABLE)?;
    if CLEARS.load(Ordering::SeqCst) != clears { return Err(UNAVAILABLE.into()); }
    // A second attempt covers a worker that exited for being idle just as the request arrived.
    for _ in 0..2 {
        if guard.as_mut().is_some_and(|w| w.user != user || !matches!(w.child.try_wait(), Ok(None))) { *guard = None; }
        if guard.is_none() { *guard = Some(spawn(user, dir, runtime)?); }
        let worker = guard.as_mut().ok_or(UNAVAILABLE)?;
        if worker.input.write_all(payload).and_then(|_| worker.input.flush()).is_ok() {
            match worker.output.recv_timeout(Duration::from_secs(180)) {
                Ok(line) => return Ok(line),
                Err(mpsc::RecvTimeoutError::Timeout) => { *guard = None; break; }
                Err(mpsc::RecvTimeoutError::Disconnected) => {}
            }
        }
        *guard = None;
    }
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn local_inference(app: tauri::AppHandle, window: tauri::WebviewWindow, user_id: String, input: Request) -> Result<Vec<String>, String> {
    if window.label() != "main" { return Err("Not allowed".into()); }
    if !valid_account(&user_id) { return Err("Invalid account".into()); }
    if !valid(&input) { return Err("Invalid request".into()); }
    let user = user_id.to_ascii_lowercase();
    let dir = app.path().app_data_dir().map_err(|_| "Local storage unavailable")?.join("search").join(&user);
    if matches!(input, Request::Clear {}) {
        return tauri::async_runtime::spawn_blocking(move || clear(&dir).map(|_| Vec::new()))
            .await.map_err(|_| "Local storage unavailable".to_string())?;
    }
    let runtime = runtime(&app)?;
    let clears = CLEARS.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let mut payload = serde_json::to_vec(&input).map_err(|_| "Invalid request")?;
        if payload.len() > MAX_REQUEST { return Err("Request too large".into()); }
        payload.push(b'\n');
        let line = exchange(&user, &dir, &runtime, clears, &payload)?;
        if line.len() > MAX_RESULT { return Err("Invalid local inference result".into()); }
        let response: serde_json::Value = serde_json::from_str(&line).map_err(|_| UNAVAILABLE)?;
        serde_json::from_value(response.get("result").cloned().ok_or(UNAVAILABLE)?).map_err(|_| "Invalid local inference result".into())
    }).await.map_err(|_| UNAVAILABLE.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(json: &str) -> bool { serde_json::from_str::<Request>(json).is_ok_and(|r| valid(&r)) }

    #[test]
    fn validates_payloads() {
        assert!(parse(r#"{"op":"search","query":"dog"}"#));
        assert!(parse(r#"{"op":"reconcile","ids":["u-a1"]}"#));
        assert!(parse(r#"{"op":"index","id":"u-a1","kind":"image","text":"x","bytes":[0,255]}"#));
        assert!(parse(r#"{"op":"clear"}"#));
        assert!(!parse(r#"{"op":"clear","path":"/etc"}"#));
        assert!(!parse(r#"{"op":"prepare"}"#));
        assert!(!parse(r#"{"op":"search","query":"dog","path":"/etc"}"#));
        assert!(!parse(r#"{"op":"reconcile","ids":["../x"]}"#));
        assert!(!parse(r#"{"op":"index","id":"u-a1","kind":"image","text":"x","bytes":[256]}"#));
        assert!(!parse(r#"{"op":"index","id":"u-a1","kind":"note","text":"x","video":{"frames":[],"duration":1}}"#));
    }

    #[test]
    fn account_id_cannot_leave_the_search_directory() {
        assert!(valid_account("0f8fad5b-d9cb-469f-a165-70867728950e"));
        for id in ["", "..", "../../../../../../../../../../../../..", "0f8fad5b-d9cb-469f-a165-70867728950/",
            "0f8fad5b/d9cb/469f/a165/70867728950e", "0f8fad5b-d9cb-469f-a165-70867728950e/..",
            "..000000-0000-0000-0000-000000000000", "0f8fad5b-d9cb-469f-a165-7086772895é"] {
            assert!(!valid_account(id), "{id}");
        }
    }

    #[test]
    fn clear_removes_only_that_account_and_drops_queued_requests() {
        let root = std::env::temp_dir().join(format!("atelier-clear-{}", std::process::id()));
        let (mine, other) = (root.join("mine"), root.join("other"));
        for dir in [&mine, &other] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("index.sqlite"), "x").unwrap();
        }
        let queued = CLEARS.load(Ordering::SeqCst);
        clear(&mine).unwrap();
        assert!(!mine.exists() && other.join("index.sqlite").exists());
        clear(&mine).unwrap(); // Nothing to delete is fine.
        let runtime = Runtime { node: "node".into(), script: "unused".into() };
        assert!(exchange("user", &mine, &runtime, queued, b"{}\n").is_err());
        assert!(!mine.exists(), "a request queued before the clear recreated the index");
        std::fs::remove_dir_all(root).unwrap();
    }
}
