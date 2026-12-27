use std::{io::{BufRead, BufReader, Write}, path::Path, process::{Child, ChildStdin, Command, Stdio}, sync::{atomic::{AtomicU64, Ordering}, mpsc, Mutex}, time::Duration};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::Error, Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};
use tauri::Manager;
use crate::index;

pub const MAX_REQUEST: usize = 45 * 1024 * 1024;
const MAX_RESULT: usize = 2 * 1024 * 1024;
pub const WORKER_FLAG: &str = "--inference-worker";
const UNAVAILABLE: &str = "Local inference unavailable";
// The worker never needs the network. macOS enforces that, whatever the model library does.
const SANDBOX: &str = "(version 1)(allow default)(deny network*)";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Image, Link, Note, Video }

/// Media crosses IPC as base64. JSON number arrays were four times the size and far slower.
mod b64 {
    use super::*;
    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&STANDARD.encode(bytes))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        STANDARD.decode(String::deserialize(d)?).map_err(D::Error::custom)
    }
    pub mod optional {
        use super::*;
        pub fn serialize<S: Serializer>(bytes: &Option<Vec<u8>>, s: S) -> Result<S::Ok, S::Error> {
            match bytes { Some(bytes) => super::serialize(bytes, s), None => s.serialize_none() }
        }
        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<u8>>, D::Error> {
            super::deserialize(d).map(Some)
        }
    }
    /// Audio samples: the little-endian bytes of the floats.
    pub mod samples {
        use super::*;
        pub fn serialize<S: Serializer>(samples: &Option<Vec<f32>>, s: S) -> Result<S::Ok, S::Error> {
            match samples {
                Some(samples) => super::serialize(&samples.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>(), s),
                None => s.serialize_none(),
            }
        }
        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<f32>>, D::Error> {
            let bytes = super::deserialize(d)?;
            if bytes.len() % 4 != 0 { return Err(D::Error::custom("not f32 samples")); }
            Ok(Some(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()))
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Frame { #[serde(with = "b64")] pub bytes: Vec<u8>, pub timestamp: f64 }

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Video {
    pub frames: Vec<Frame>,
    pub duration: f64,
    #[serde(default, with = "b64::samples", skip_serializing_if = "Option::is_none")]
    pub samples: Option<Vec<f32>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Item { pub id: String, pub kind: Kind, pub text: String }

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    /// Deletes this account's index. Handled here; the worker never sees it.
    Clear {},
    /// Loads the text model ahead of the first query.
    Warm {},
    Reconcile { ids: Vec<String> },
    /// Which of these still need an `index` request. Carries no media.
    Stale { items: Vec<Item> },
    Search {
        query: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<Kind>,
        /// Keyword matches now, answered by the app process without the worker.
        #[serde(rename = "literalOnly", skip_serializing_if = "Option::is_none")]
        literal_only: Option<bool>,
        /// Echoed back. A search with a newer ID supersedes queued ones.
        #[serde(rename = "queryId", skip_serializing_if = "Option::is_none")]
        query_id: Option<String>,
    },
    Index {
        id: String,
        kind: Kind,
        text: String,
        #[serde(default, with = "b64::optional", skip_serializing_if = "Option::is_none")]
        bytes: Option<Vec<u8>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        video: Option<Video>,
    },
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("u-").is_some_and(|rest| (1..=90).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

// Limits mirror the Electron bridge (embed.cjs); lengths are UTF-16 units, as the renderer counts them.
pub fn valid(request: &Request) -> bool {
    match request {
        Request::Clear {} | Request::Warm {} => true,
        Request::Reconcile { ids } => ids.len() <= 100_000 && ids.iter().all(|id| valid_id(id)),
        Request::Stale { items } => items.len() <= 1000
            && items.iter().all(|i| valid_id(&i.id) && i.text.encode_utf16().count() <= 8192),
        Request::Search { query, query_id, .. } => query.encode_utf16().count() <= 1024
            && query_id.as_ref().is_none_or(|q| q.len() <= 64 && q.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')),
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
pub fn valid_account(id: &str) -> bool {
    id.len() == 36 && id.chars().enumerate().all(|(i, c)| {
        if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() }
    })
}

struct Worker { user: String, child: Child, input: ChildStdin, output: mpsc::Receiver<String> }
impl Drop for Worker {
    fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
}
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);
/// Counts index deletions, so a request queued before one cannot recreate the index after it.
static CLEARS: AtomicU64 = AtomicU64::new(0);
/// The newest search's `queryId`.
static LATEST: Mutex<Option<String>> = Mutex::new(None);

fn superseded(query_id: Option<&str>) -> bool {
    query_id.is_some_and(|id| LATEST.lock().is_ok_and(|latest| latest.as_deref() != Some(id)))
}

/// The worker is this executable again, with the network denied by macOS.
fn spawn(user: &str, dir: &Path, exe: &Path) -> Result<Worker, String> {
    std::fs::create_dir_all(dir).map_err(|_| "Local storage unavailable")?;
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.args(["-p", SANDBOX]).arg(exe).arg(WORKER_FLAG).arg(dir.join("index.sqlite"));
    // Nothing else in the environment may steer the runtime. HOME locates the model cache.
    command.env_clear();
    for name in ["HOME", "TMPDIR"] {
        if let Some(value) = std::env::var_os(name) { command.env(name, value); }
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

/// `Ok(None)` means a newer search arrived while this one was queued.
fn exchange(user: &str, dir: &Path, exe: &Path, clears: u64, query_id: Option<&str>, payload: &[u8]) -> Result<Option<String>, String> {
    let mut guard = WORKER.lock().map_err(|_| UNAVAILABLE)?;
    if CLEARS.load(Ordering::SeqCst) != clears { return Err(UNAVAILABLE.into()); }
    if superseded(query_id) { return Ok(None); }
    // A second attempt covers a worker that exited for being idle just as the request arrived.
    for _ in 0..2 {
        if guard.as_mut().is_some_and(|w| w.user != user || !matches!(w.child.try_wait(), Ok(None))) { *guard = None; }
        if guard.is_none() { *guard = Some(spawn(user, dir, exe)?); }
        let worker = guard.as_mut().ok_or(UNAVAILABLE)?;
        if worker.input.write_all(payload).and_then(|_| worker.input.flush()).is_ok() {
            match worker.output.recv_timeout(Duration::from_secs(180)) {
                Ok(line) => return Ok(Some(line)),
                Err(mpsc::RecvTimeoutError::Timeout) => { *guard = None; break; }
                Err(mpsc::RecvTimeoutError::Disconnected) => {}
            }
        }
        *guard = None;
    }
    Err(UNAVAILABLE.into())
}

fn result(line: &str) -> Result<Value, String> {
    if line.len() > MAX_RESULT { return Err("Invalid local inference result".into()); }
    let response: Value = serde_json::from_str(line).map_err(|_| UNAVAILABLE)?;
    let result = response.get("result").cloned().ok_or(UNAVAILABLE)?;
    let ids = result.as_array().is_some_and(|ids| ids.iter().all(Value::is_string));
    if !ids && result != json!({ "ok": true }) { return Err("Invalid local inference result".into()); }
    Ok(result)
}

/// A search that sent a `queryId` gets it back beside the IDs.
fn reply(query_id: Option<String>, ids: Value) -> Value {
    match query_id {
        Some(query_id) => json!({ "queryId": query_id, "ids": ids }),
        None => ids,
    }
}

#[tauri::command]
pub async fn local_inference(app: tauri::AppHandle, window: tauri::WebviewWindow, user_id: String, input: Request) -> Result<Value, String> {
    if window.label() != "main" { return Err("Not allowed".into()); }
    if !valid_account(&user_id) { return Err("Invalid account".into()); }
    if !valid(&input) { return Err("Invalid request".into()); }
    let user = user_id.to_ascii_lowercase();
    let dir = app.path().app_data_dir().map_err(|_| "Local storage unavailable")?.join("search").join(&user);
    if matches!(input, Request::Clear {}) {
        // Clearing is the sign-out step, so captures stop being made for this account.
        crate::capture::unbind(&app);
        return tauri::async_runtime::spawn_blocking(move || clear(&dir).map(|_| json!([])))
            .await.map_err(|_| "Local storage unavailable".to_string())?;
    }
    let query_id = match &input { Request::Search { query_id, .. } => query_id.clone(), _ => None };
    if let (Some(id), Ok(mut latest)) = (&query_id, LATEST.lock()) { *latest = Some(id.clone()); }
    let exe = std::env::current_exe().map_err(|_| UNAVAILABLE)?;
    let clears = CLEARS.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        if let Request::Search { query, kind, literal_only: Some(true), .. } = &input {
            let ids = index::literal_at(&dir.join("index.sqlite"), query, kind.as_ref()).map_err(|_| UNAVAILABLE)?;
            return Ok(reply(query_id, json!(ids)));
        }
        let mut payload = serde_json::to_vec(&input).map_err(|_| "Invalid request")?;
        if payload.len() > MAX_REQUEST { return Err("Request too large".into()); }
        payload.push(b'\n');
        match exchange(&user, &dir, &exe, clears, query_id.as_deref(), &payload)? {
            Some(line) => Ok(reply(query_id, result(&line)?)),
            None => Ok(json!({ "queryId": query_id, "superseded": true })),
        }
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
        assert!(parse(r#"{"op":"index","id":"u-a1","kind":"image","text":"x","bytes":"AP8="}"#));
        assert!(parse(r#"{"op":"stale","items":[{"id":"u-a1","kind":"image","text":"x"}]}"#));
        assert!(!parse(r#"{"op":"stale","items":[{"id":"../x","kind":"image","text":"x"}]}"#));
        assert!(!parse(r#"{"op":"stale","items":[{"id":"u-a1","kind":"image","text":"x","bytes":[1]}]}"#));
        assert!(parse(r#"{"op":"clear"}"#));
        assert!(!parse(r#"{"op":"clear","path":"/etc"}"#));
        assert!(!parse(r#"{"op":"prepare"}"#));
        assert!(parse(r#"{"op":"warm"}"#));
        assert!(!parse(r#"{"op":"warm","path":"/etc"}"#));
        assert!(parse(r#"{"op":"search","query":"dog","literalOnly":true,"queryId":"q_1-A"}"#));
        assert!(!parse(r#"{"op":"search","query":"dog","queryId":"a b"}"#));
        assert!(!parse(&format!(r#"{{"op":"search","query":"dog","queryId":"{}"}}"#, "a".repeat(65))));
        assert!(!parse(r#"{"op":"search","query":"dog","literalOnly":"yes"}"#));
        assert!(!parse(r#"{"op":"search","query":"dog","path":"/etc"}"#));
        assert!(!parse(r#"{"op":"reconcile","ids":["../x"]}"#));
        assert!(!parse(r#"{"op":"index","id":"u-a1","kind":"image","text":"x","bytes":[0,255]}"#));
        assert!(!parse(r#"{"op":"index","id":"u-a1","kind":"image","text":"x","bytes":"not base64"}"#));
        assert!(!parse(r#"{"op":"index","id":"u-a1","kind":"video","text":"x","video":{"frames":[{"bytes":"AQ==","timestamp":0}],"duration":1,"samples":"AAA="}}"#));
        assert!(!parse(r#"{"op":"index","id":"u-a1","kind":"note","text":"x","video":{"frames":[],"duration":1}}"#));
    }

    #[test]
    fn media_survives_the_trip_to_the_worker() {
        let json = r#"{"op":"index","id":"u-a1","kind":"video","text":"x","bytes":"AP8=","video":{"frames":[{"bytes":"AQI=","timestamp":0.0}],"duration":1.0,"samples":"AACAPg=="}}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Index { bytes, video: Some(video), .. } = &request else { panic!("not an index request") };
        assert_eq!(bytes.as_deref(), Some(&[0, 255][..]));
        assert_eq!((&video.frames[0].bytes[..], video.samples.as_deref()), (&[1, 2][..], Some(&[0.25][..])));
        assert_eq!(serde_json::to_string(&request).unwrap(), json);
        // As Tauri reads command arguments: from a value, not from text.
        assert!(Request::deserialize(serde_json::from_str::<Value>(json).unwrap()).is_ok());
    }

    #[test]
    fn newer_search_supersedes_older_ones() {
        *LATEST.lock().unwrap() = Some("b".into());
        assert!(superseded(Some("a")) && !superseded(Some("b")) && !superseded(None));
    }

    #[test]
    fn only_ids_or_ready_come_back_from_the_worker() {
        assert_eq!(result(r#"{"result":["u-a"]}"#).unwrap(), json!(["u-a"]));
        assert_eq!(result(r#"{"result":{"ok":true}}"#).unwrap(), json!({ "ok": true }));
        for bad in [r#"{"error":"x"}"#, r#"{"result":[1]}"#, r#"{"result":{"path":"/"}}"#, "nonsense"] {
            assert!(result(bad).is_err(), "{bad}");
        }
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
        assert!(exchange("user", &mine, Path::new("unused"), queued, None, b"{}\n").is_err());
        assert!(!mine.exists(), "a request queued before the clear recreated the index");
        std::fs::remove_dir_all(root).unwrap();
    }
}
