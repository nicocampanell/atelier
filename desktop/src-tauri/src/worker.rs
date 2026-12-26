//! The `--inference-worker` child process: JSON lines in and out, one request at a time.
//! Only exiting reliably returns model memory, so it exits when idle.
use std::{io::{BufRead, Write}, path::Path, sync::mpsc, time::Duration};

use serde_json::{json, Value};

use crate::{index::Index, inference::{valid, Request, MAX_REQUEST}, model::{Encoder, Input, Model}, Res};

/// Text only: stay warm between searches.
const IDLE: Duration = Duration::from_secs(60);
/// With a vision or audio encoder resident: leave soon after the indexing burst.
const IDLE_HEAVY: Duration = Duration::from_secs(10);

/// Creates the model on first use, so keyword search never pays for it.
#[derive(Default)]
struct Lazy(Option<Model>);
impl Lazy {
    fn get(&mut self) -> Res<&mut Model> {
        if self.0.is_none() {
            self.0 = Some(Model::new()?);
        }
        self.0.as_mut().ok_or_else(|| "no model".into())
    }
}
impl Encoder for Lazy {
    fn encode(&mut self, input: Input) -> Res<Vec<f32>> {
        self.get()?.encode(input)
    }
}

fn handle(index: &mut Index, model: &mut Lazy, line: &str) -> Res<Value> {
    if line.len() > MAX_REQUEST {
        return Err("request too large".into());
    }
    let request: Request = serde_json::from_str(line).map_err(|e| e.to_string())?;
    if !valid(&request) {
        return Err("invalid request".into());
    }
    match &request {
        Request::Clear {} => Err("the app handles clear".into()),
        Request::Warm {} => index.warm(model).map(|_| json!({ "ok": true })),
        Request::Reconcile { ids } => index.reconcile(ids).map(|_| json!([])),
        Request::Stale { items } => index.stale(items).map(|ids| json!(ids)),
        Request::Search { query, kind, literal_only, .. } => {
            let ids = if *literal_only == Some(true) { index.literal(query, kind.as_ref())? } else { index.search(model, query, kind.as_ref())? };
            Ok(json!(ids))
        }
        Request::Index { id, kind, text, bytes, video } => {
            index.index(model, id, kind, text, bytes.as_deref(), video.as_ref()).map(|_| json!([]))
        }
    }
}

pub fn run(file: &Path) -> Res<()> {
    let mut index = Index::open(file)?;
    let mut model = Lazy::default();
    let (send, requests) = mpsc::sync_channel(1);
    // A closed stdin (the app quit) ends the channel once queued requests are done.
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if send.send(line).is_err() {
                break;
            }
        }
    });
    let mut out = std::io::stdout().lock();
    loop {
        let idle = if model.0.as_ref().is_some_and(Model::heavy) { IDLE_HEAVY } else { IDLE };
        let Ok(line) = requests.recv_timeout(idle) else { return Ok(()) };
        let reply = match handle(&mut index, &mut model, &line) {
            Ok(result) => json!({ "result": result }),
            Err(_) => json!({ "error": "Local inference unavailable" }),
        };
        drop(line);
        writeln!(out, "{reply}").and_then(|_| out.flush()).map_err(|e| e.to_string())?;
    }
}
