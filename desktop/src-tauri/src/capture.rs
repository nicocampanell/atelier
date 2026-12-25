//! Figma and Slack capture: supervises the Swift helper (this same executable) and keeps every capture
//! on disk until the renderer says it saved it.
use std::{fs, io::{BufRead, BufReader, Write}, os::unix::fs::{DirBuilderExt, OpenOptionsExt}, path::PathBuf,
    process::{ChildStdin, Command, Stdio}, sync::Mutex, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};
use crate::{inference::valid_account, Res};

pub const HELPER_FLAG: &str = "--capture-helper";
const RETRY_AFTER: Duration = Duration::from_secs(30);
const MAX_PNG_BASE64: usize = (25 * 1024 * 1024usize).div_ceil(3) * 4;
const NUDGE: &str = "window.dispatchEvent(new Event('atelier:pending-capture'))";

extern "C" {
    fn atelier_pilot_capture(mode: i32, prompt: i32) -> i32;
}

/// Runs the helper in this process. Never returns for the normal and preview modes.
pub fn helper(args: &[String]) -> i32 {
    let has = |flag: &str| args.iter().any(|a| a == flag);
    let mode = if has("--self-test") { 1 } else if has("--preview-test") { 2 } else { 0 };
    // SAFETY: called once, on the main thread, before anything else touches AppKit.
    unsafe { atelier_pilot_capture(mode, has("--prompt") as i32) }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source { Figma, Slack }

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Capture {
    pub id: String,
    pub source: Source,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(rename = "pngBase64", skip_serializing_if = "Option::is_none")]
    pub png_base64: Option<String>,
}

fn valid(c: &Capture) -> bool {
    (1..=64).contains(&c.id.len()) && c.id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        && !c.title.is_empty() && c.title.chars().count() <= 300
        && c.body.as_ref().is_none_or(|b| b.chars().count() <= 20_000)
        && c.url.as_ref().is_none_or(|u| u.len() <= 8192 && u.starts_with("https://"))
        && c.png_base64.as_ref().is_none_or(|p| p.len() <= MAX_PNG_BASE64)
}

/// What is on disk: the capture and the account that was signed in when it was made.
#[derive(Deserialize, Serialize)]
struct Stored { owner: String, capture: Capture }

struct Entry { owner: String, capture: Capture, file: PathBuf, retry: Option<Instant> }

/// Oldest first, one file per capture.
pub struct Queue { dir: PathBuf, entries: Vec<Entry> }

impl Queue {
    pub fn open(dir: PathBuf) -> Self {
        let mut files: Vec<PathBuf> = fs::read_dir(&dir).into_iter().flatten().flatten()
            .map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
        files.sort();
        let entries = files.into_iter().filter_map(|file| {
            let Stored { owner, capture } = serde_json::from_slice(&fs::read(&file).ok()?).ok()?;
            (valid_account(&owner) && valid(&capture)).then_some(Entry { owner, capture, file, retry: None })
        }).collect();
        Self { dir, entries }
    }

    pub fn push(&mut self, owner: &str, capture: Capture) -> Res<()> {
        if !valid_account(owner) || !valid(&capture) { return Err("Invalid capture".into()); }
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&self.dir).map_err(|e| e.to_string())?;
        let millis = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
        let file = self.dir.join(format!("{millis:015}-{}.json", capture.id));
        let temp = file.with_extension("part");
        let stored = Stored { owner: owner.to_ascii_lowercase(), capture };
        let written = (|| {
            let mut out = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&temp)?;
            out.write_all(&serde_json::to_vec(&stored)?)?;
            out.sync_all()?;
            fs::rename(&temp, &file)
        })();
        if let Err(error) = written {
            let _ = fs::remove_file(&temp);
            return Err(error.to_string());
        }
        self.entries.push(Entry { owner: stored.owner, capture: stored.capture, file, retry: None });
        Ok(())
    }

    /// The same capture is returned, to its own account only, until it is finished.
    pub fn pending(&self, user: &str, now: Instant) -> Option<Capture> {
        self.entries.iter().find(|e| e.owner.eq_ignore_ascii_case(user) && e.retry.is_none_or(|at| now >= at))
            .map(|e| e.capture.clone())
    }

    /// Success removes it. Failure holds it back briefly, so a polling renderer does not spin.
    pub fn finish(&mut self, user: &str, id: &str, success: bool, now: Instant) -> Res<()> {
        let Some(index) = self.entries.iter().position(|e| e.capture.id == id) else { return Ok(()) };
        if !self.entries[index].owner.eq_ignore_ascii_case(user) { return Err("Not this account's capture".into()); }
        if !success {
            self.entries[index].retry = Some(now + RETRY_AFTER);
            return Ok(());
        }
        match fs::remove_file(&self.entries[index].file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        self.entries.remove(index);
        Ok(())
    }
}

/// `user` is the signed-in account that new captures belong to.
pub struct Captures { queue: Mutex<Queue>, helper: Mutex<Option<ChildStdin>>, user: Mutex<Option<String>> }

impl Captures {
    fn tell(&self, line: &str) {
        if let Some(stdin) = self.helper.lock().unwrap().as_mut() {
            let _ = writeln!(stdin, "{line}").and_then(|()| stdin.flush());
        }
    }

    /// Without an account the helper refuses to capture and drops one in progress.
    fn bind(&self, user: Option<String>) {
        let mut current = self.user.lock().unwrap();
        if *current == user { return; }
        self.tell(&format!("user {}", user.as_deref().unwrap_or_default()));
        *current = user;
    }
}

fn main_only<R: tauri::Runtime>(window: &tauri::Webview<R>) -> Res<()> {
    (window.label() == "main").then_some(()).ok_or_else(|| "Not allowed".into())
}

/// Sign-out, or the page being replaced. Queued captures stay on disk for their owner.
pub fn unbind<R: tauri::Runtime, M: Manager<R>>(app: &M) {
    if let Some(captures) = app.try_state::<Captures>() { captures.bind(None); }
}

/// Polling also registers the signed-in account: the renderer only polls while signed in.
#[tauri::command]
pub async fn get_pending_capture(webview: tauri::Webview, captures: State<'_, Captures>, user_id: String) -> Res<Option<Capture>> {
    main_only(&webview)?;
    if !valid_account(&user_id) { return Err("Invalid account".into()); }
    let user = user_id.to_ascii_lowercase();
    captures.bind(Some(user.clone()));
    Ok(captures.queue.lock().unwrap().pending(&user, Instant::now()))
}

#[tauri::command]
pub async fn finish_capture(webview: tauri::Webview, captures: State<'_, Captures>, user_id: String, id: String, success: bool) -> Res<()> {
    main_only(&webview)?;
    if !valid_account(&user_id) { return Err("Invalid account".into()); }
    let result = captures.queue.lock().unwrap().finish(&user_id, &id, success, Instant::now());
    let saved = success && result.is_ok();
    captures.tell(&format!("{} {}", if saved { "saved" } else { "failed" }, id.replace(char::is_whitespace, "")));
    result
}

/// Smoke builds get an empty throwaway queue and no helper: a test must never read, deliver or delete a
/// real pending capture, or ask for permissions.
pub fn setup(app: &tauri::App) -> tauri::Result<()> {
    let smoke = cfg!(feature = "smoke");
    let data = if smoke { std::env::temp_dir().join(format!("atelier-smoke-{}", std::process::id())) } else { app.path().app_data_dir()? };
    app.manage(Captures { queue: Mutex::new(Queue::open(data.join("pending-captures"))), helper: Mutex::new(None), user: Mutex::new(None) });
    if !smoke {
        menu(app)?;
        supervise(app.handle().clone(), data.join("capture-prompted"));
    }
    Ok(())
}

fn menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, Submenu};
    let handle = app.handle();
    let menu = Menu::default(handle)?;
    menu.append(&Submenu::with_items(handle, "Capture", true, &[
        &MenuItem::with_id(handle, "capture-arm", "Capture Next Click", true, None::<&str>)?,
        &MenuItem::with_id(handle, "capture-permissions", "Capture Permissions…", true, None::<&str>)?,
    ])?)?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "capture-arm" => app.state::<Captures>().tell("arm"),
        "capture-permissions" => app.state::<Captures>().tell("permissions"),
        _ => {}
    });
    Ok(())
}

#[derive(Deserialize)]
struct Line { event: String, owner: Option<String>, capture: Option<Capture> }

/// Keeps one helper running. It exits by itself when this process closes its stdin.
fn supervise<R: tauri::Runtime>(app: tauri::AppHandle<R>, prompted: PathBuf) {
    std::thread::spawn(move || loop {
        let started = Instant::now();
        let mut command = match std::env::current_exe() { Ok(exe) => Command::new(exe), Err(_) => return };
        command.arg(HELPER_FLAG).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        // Ask for permissions once; afterwards only from the menu or a capture attempt.
        if !prompted.exists() {
            command.arg("--prompt");
            if let Some(dir) = prompted.parent() { let _ = fs::create_dir_all(dir); }
            let _ = fs::write(&prompted, b"");
        }
        if let Ok(mut child) = command.spawn() {
            let captures = app.state::<Captures>();
            *captures.helper.lock().unwrap() = child.stdin.take();
            if let Some(user) = captures.user.lock().unwrap().as_deref() { captures.tell(&format!("user {user}")); }
            if let Some(stdout) = child.stdout.take() {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    receive(&app, &line);
                }
            }
            *captures.helper.lock().unwrap() = None;
            let _ = child.kill();
            let _ = child.wait();
        }
        // A helper that dies at once is retried slowly.
        std::thread::sleep(Duration::from_secs(if started.elapsed() < Duration::from_secs(10) { 30 } else { 1 }));
    });
}

fn receive<R: tauri::Runtime>(app: &tauri::AppHandle<R>, line: &str) {
    let Ok(Line { event, owner, capture }) = serde_json::from_str(line) else { return };
    let ("captured", Some(owner), Some(capture)) = (event.as_str(), owner, capture) else { return };
    let captures = app.state::<Captures>();
    let id = capture.id.clone();
    let pushed = captures.queue.lock().unwrap().push(&owner, capture);
    if pushed.is_err() {
        captures.tell(&format!("lost {id}"));
    } else if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(NUDGE);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "11111111-1111-4111-8111-111111111111";
    const B: &str = "22222222-2222-4222-8222-222222222222";

    fn capture(id: &str) -> Capture {
        Capture { id: id.into(), source: Source::Slack, title: "Sam in general".into(), body: Some("hi".into()), url: None, png_base64: None }
    }
    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("atelier-queue-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn queued_until_acknowledged_across_restarts() {
        let dir = temp("ack");
        let now = Instant::now();
        let mut queue = Queue::open(dir.clone());
        assert!(queue.pending(A, now).is_none());
        queue.push(A, capture("aa")).unwrap();
        std::thread::sleep(Duration::from_millis(2));
        queue.push(A, capture("bb")).unwrap();
        assert_eq!(queue.pending(A, now).unwrap().id, "aa");
        assert_eq!(queue.pending(A, now).unwrap().id, "aa");
        let mut queue = Queue::open(dir.clone());
        assert_eq!(queue.pending(A, now).unwrap().id, "aa");
        queue.finish(A, "aa", true, now).unwrap();
        assert_eq!(queue.pending(A, now).unwrap().id, "bb");
        assert_eq!(Queue::open(dir.clone()).entries.len(), 1);
        queue.finish(A, "unknown", true, now).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn another_account_never_sees_or_finishes_a_capture() {
        let dir = temp("owner");
        let now = Instant::now();
        let mut queue = Queue::open(dir.clone());
        queue.push(A, capture("aa")).unwrap();
        assert!(queue.push("", capture("bb")).is_err());
        assert!(queue.pending(B, now).is_none());
        assert!(queue.finish(B, "aa", true, now).is_err());
        let queue = Queue::open(dir.clone());
        assert!(queue.pending(B, now).is_none());
        assert_eq!(queue.pending(A, now).unwrap().id, "aa");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_save_is_retried_later() {
        let dir = temp("retry");
        let now = Instant::now();
        let mut queue = Queue::open(dir.clone());
        queue.push(A, capture("aa")).unwrap();
        queue.finish(A, "aa", false, now).unwrap();
        assert!(queue.pending(A, now).is_none());
        assert_eq!(queue.pending(A, now + RETRY_AFTER).unwrap().id, "aa");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unsafe_captures_and_matches_the_renderer_contract() {
        let mut queue = Queue::open(temp("invalid"));
        assert!(queue.push(A, capture("../x")).is_err());
        assert!(queue.push(A, Capture { url: Some("file:///etc".into()), ..capture("aa") }).is_err());
        let json = serde_json::to_value(Capture { png_base64: Some("eA==".into()), source: Source::Figma, ..capture("aa") }).unwrap();
        assert_eq!(json, serde_json::json!({"id":"aa","source":"figma","title":"Sam in general","body":"hi","pngBase64":"eA=="}));
    }
}
