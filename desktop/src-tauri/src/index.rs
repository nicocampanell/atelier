//! The per-account SQLite index: a port of desktop/index-store.cjs that reads its databases.
use std::{collections::{HashMap, HashSet, VecDeque}, path::Path, sync::LazyLock, time::Duration};

use rusqlite::{params, Connection, OpenFlags};
use sha2::{Digest, Sha256};

use crate::{inference::{Item, Kind, Video}, model::{js_space, Encoder, Input, DIMENSIONS}, Res};

/// Part of every vector's hash. Changing it re-embeds the whole library.
const VERSION: &str = "eg2-daa72c51-q4-768-v1";
/// The `VERSION` of databases written before they recorded it.
const UNSTAMPED: &str = "eg2-daa72c51-q4-768-v1";
/// Meaning matches stay if their excess over the minimum is within this much of the best one's.
const MARGIN: f32 = 0.04;
/// The mean embedding of queries about nothing in particular (desktop/bench/search-background.mjs).
/// A vector's dot with it is what it scores whatever is asked. Short notes, links and file names score
/// high on everything, so a match is measured from there, not from zero.
const BACKGROUND: &[u8] = include_bytes!("background.f32");
/// How far above that a vector must be to match.
const MINIMUM: f32 = 0.06;
const CACHED_QUERIES: usize = 32;

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

fn kind_name(kind: &Kind) -> &'static str {
    match kind {
        Kind::Image => "image",
        Kind::Link => "link",
        Kind::Note => "note",
        Kind::Video => "video",
    }
}

/// `String(number)` as JavaScript writes it, because timestamps are hashed as text.
fn js_number(x: f64) -> String {
    if x == 0.0 {
        return "0".into();
    }
    if x < 0.0 {
        return format!("-{}", js_number(-x));
    }
    let scientific = format!("{x:e}");
    let (mantissa, exponent) = scientific.split_once('e').expect("LowerExp");
    let digits = mantissa.replace('.', "");
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().expect("LowerExp") + 1;
    if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat(-n as usize))
    } else {
        let point = if k == 1 { "" } else { "." };
        format!("{}{point}{}e{:+}", &digits[..1], &digits[1..], n - 1)
    }
}

/// `localeCompare` for reference IDs ([A-Za-z0-9-]): hyphen, digits, then letters ignoring case,
/// with lowercase first among otherwise equal IDs.
fn id_order(id: &str) -> (Vec<(u8, u8)>, Vec<bool>) {
    let primary = id.bytes().map(|b| match b {
        b'0'..=b'9' => (1, b),
        b if b.is_ascii_alphabetic() => (2, b.to_ascii_lowercase()),
        b => (0, b),
    }).collect();
    (primary, id.bytes().map(|b| b.is_ascii_uppercase()).collect())
}

fn hash_of(parts: &[&[u8]]) -> String {
    let mut digest = Sha256::new();
    digest.update(VERSION);
    for part in parts {
        digest.update(part);
    }
    digest.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// A version as `PRAGMA user_version` can hold it.
fn stamp(version: &str) -> i32 {
    let digest = Sha256::digest(version);
    i32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]])
}

/// Keyword matches only. Never touches the model.
fn literal(db: &Connection, query: &str, kind: Option<&str>) -> Res<Vec<String>> {
    static WORD: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"[\p{L}\p{N}]+").expect("pattern"));
    let words: Vec<String> = WORD.find_iter(query).take(24).map(|w| format!("\"{}\"*", w.as_str())).collect();
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = db.prepare("SELECT words.id FROM words JOIN refs ON refs.id=words.id WHERE words MATCH ?1 AND (?2 IS NULL OR kind=?2) ORDER BY rank LIMIT 80").map_err(err)?;
    let rows = statement.query_map(params![words.join(" AND "), kind], |row| row.get(0)).map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

/// Keyword search from the app process, so it never waits for the worker.
pub fn literal_at(file: &Path, query: &str, kind: Option<&Kind>) -> Res<Vec<String>> {
    if !file.exists() {
        return Ok(Vec::new());
    }
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    db.busy_timeout(Duration::from_secs(2)).map_err(err)?;
    literal(&db, query, kind.map(kind_name))
}

/// Every stored vector, contiguous, in the order the SQL join returns them (which breaks ties).
struct Matrix {
    /// id, kind, channel
    rows: Vec<(String, String, usize)>,
    values: Vec<f32>,
    /// One per row: its dot with the background vector.
    baseline: Vec<f32>,
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut sums = [0.0f32; 16];
    for (x, y) in a.chunks_exact(16).zip(b.chunks_exact(16)) {
        for i in 0..16 {
            sums[i] += x[i] * y[i];
        }
    }
    sums.iter().sum()
}

pub struct Index {
    db: Connection,
    matrix: Option<Matrix>,
    /// Recent query embeddings, newest first. Typing and deleting repeats them.
    queries: VecDeque<(String, Vec<f32>)>,
    background: Vec<f32>,
}

impl Index {
    pub fn open(file: &Path) -> Res<Self> {
        let db = Connection::open(file).map_err(err)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
        db.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS refs(id TEXT PRIMARY KEY,kind TEXT,body TEXT);
            CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(id UNINDEXED,body);
            CREATE TABLE IF NOT EXISTS vectors(id TEXT REFERENCES refs(id) ON DELETE CASCADE,
              channel TEXT,hash TEXT,data BLOB,PRIMARY KEY(id,channel));
            CREATE TABLE IF NOT EXISTS partial(id TEXT PRIMARY KEY REFERENCES refs(id) ON DELETE CASCADE);").map_err(err)?;
        // `stale` trusts stored media vectors without seeing the media, so another model's must go.
        let stored: i32 = db.query_row("PRAGMA user_version", [], |row| row.get(0)).map_err(err)?;
        if stored != stamp(VERSION) {
            if stored != 0 || VERSION != UNSTAMPED {
                db.execute("DELETE FROM vectors", []).map_err(err)?;
            }
            if stored == 0 {
                // Older builds did not mark a video that died between its two vectors. Send those
                // without a soundtrack once more; silent ones are complete after that.
                db.execute("INSERT OR IGNORE INTO partial SELECT id FROM refs WHERE kind='video'
                    AND NOT EXISTS(SELECT 1 FROM vectors WHERE id=refs.id AND channel='audio')", []).map_err(err)?;
            }
            db.pragma_update(None, "user_version", stamp(VERSION)).map_err(err)?;
        }
        let background = BACKGROUND.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        Ok(Self { db, matrix: None, queries: VecDeque::new(), background })
    }

    fn drop_vector(&self, id: &str, channel: &str) -> Res<()> {
        self.db.execute("DELETE FROM vectors WHERE id=?1 AND channel=?2", [id, channel]).map(drop).map_err(err)
    }

    /// Embeds only what changed, judged by the hash of the inputs.
    fn store(&self, model: &mut dyn Encoder, id: &str, channel: &str, parts: &[&[u8]], input: Input) -> Res<()> {
        let hash = hash_of(parts);
        let current = self.db.query_row("SELECT 1 FROM vectors WHERE id=?1 AND channel=?2 AND hash=?3", [id, channel, &hash], |_| Ok(()));
        if current.is_ok() {
            return Ok(());
        }
        // Removed first: a stale vector must not outlive content that fails to embed.
        self.drop_vector(id, channel)?;
        let data: Vec<u8> = model.encode(input)?.iter().flat_map(|v| v.to_le_bytes()).collect();
        self.db.execute("INSERT INTO vectors VALUES(?1,?2,?3,?4)", params![id, channel, hash, data]).map(drop).map_err(err)
    }

    pub fn index(&mut self, model: &mut dyn Encoder, id: &str, kind: &Kind, text: &str, bytes: Option<&[u8]>, video: Option<&Video>) -> Res<()> {
        self.matrix = None;
        let tx = self.db.unchecked_transaction().map_err(err)?;
        tx.execute("INSERT INTO refs VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET body=excluded.body, kind=excluded.kind", [id, kind_name(kind), text]).map_err(err)?;
        tx.execute("DELETE FROM words WHERE id=?1", [id]).map_err(err)?;
        tx.execute("INSERT INTO words VALUES(?1,?2)", [id, text]).map_err(err)?;
        tx.commit().map_err(err)?;
        // No text is not an error: the image or video still needs its vector.
        if text.chars().all(js_space) {
            self.drop_vector(id, "text")?;
        } else {
            self.store(model, id, "text", &[text.as_bytes()], Input::Document(text))?;
        }
        if let Some(bytes) = bytes {
            self.store(model, id, "media", &[bytes], Input::Image(bytes))?;
        }
        if let Some(video) = video {
            let times: Vec<String> = video.frames.iter().map(|f| js_number(f.timestamp)).collect();
            let duration = js_number(video.duration);
            let mut parts: Vec<&[u8]> = vec![duration.as_bytes()];
            for (time, frame) in times.iter().zip(&video.frames) {
                parts.extend([time.as_bytes(), &frame.bytes]);
            }
            if video.frames.windows(2).any(|pair| pair[1].timestamp <= pair[0].timestamp) || video.frames.iter().any(|f| f.bytes.is_empty()) {
                return Err("invalid video".into());
            }
            // Two vectors make a video. Marked until both are in, in case the app dies between them.
            self.db.execute("INSERT OR IGNORE INTO partial VALUES(?1)", [id]).map_err(err)?;
            self.store(model, id, "media", &parts, Input::Video(video.frames.iter().map(|f| f.bytes.as_slice()).collect()))?;
            match video.samples.as_deref().filter(|s| !s.is_empty()) {
                Some(samples) => {
                    let raw: Vec<u8> = samples.iter().flat_map(|v| v.to_le_bytes()).collect();
                    self.store(model, id, "audio", &[&raw], Input::Audio(samples))?;
                }
                None => self.drop_vector(id, "audio")?,
            }
            self.db.execute("DELETE FROM partial WHERE id=?1", [id]).map_err(err)?;
        }
        Ok(())
    }

    /// The items `index` still has work for, judged without their media: files never change for an
    /// ID, so a stored media vector is current. Everything is read from the database, so a deleted
    /// index, another account's or a half-finished item all answer correctly.
    pub fn stale(&self, items: &[Item]) -> Res<Vec<String>> {
        let mut current = self.db.prepare("SELECT 1 FROM refs r WHERE id=?1 AND kind=?2 AND body=?3
            AND (SELECT hash FROM vectors WHERE id=r.id AND channel='text') IS ?4
            AND (?5=0 OR EXISTS(SELECT 1 FROM vectors WHERE id=r.id AND channel='media'))
            AND NOT EXISTS(SELECT 1 FROM partial WHERE id=r.id)").map_err(err)?;
        let mut stale = Vec::new();
        for Item { id, kind, text } in items {
            let hash = (!text.chars().all(js_space)).then(|| hash_of(&[text.as_bytes()]));
            let media = matches!(kind, Kind::Image | Kind::Video);
            if !current.exists(params![id, kind_name(kind), text, hash, media]).map_err(err)? {
                stale.push(id.clone());
            }
        }
        Ok(stale)
    }

    pub fn reconcile(&mut self, ids: &[String]) -> Res<()> {
        let keep: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let mut statement = self.db.prepare("SELECT id FROM refs").map_err(err)?;
        let stored: Vec<String> = statement.query_map([], |row| row.get(0)).map_err(err)?.collect::<Result<_, _>>().map_err(err)?;
        for id in stored.iter().filter(|id| !keep.contains(id.as_str())) {
            self.matrix = None;
            self.db.execute("DELETE FROM words WHERE id=?1", [id]).map_err(err)?;
            self.db.execute("DELETE FROM refs WHERE id=?1", [id]).map_err(err)?;
        }
        Ok(())
    }

    pub fn load_matrix(&mut self) -> Res<()> {
        if self.matrix.is_some() {
            return Ok(());
        }
        let mut matrix = Matrix { rows: Vec::new(), values: Vec::new(), baseline: Vec::new() };
        let mut statement = self.db.prepare("SELECT id,channel,data,kind FROM vectors JOIN refs USING(id)").map_err(err)?;
        let mut rows = statement.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let channel = match row.get_ref(1).map_err(err)?.as_str() {
                Ok("text") => 0,
                Ok("media") => 1,
                Ok("audio") => 2,
                _ => continue,
            };
            let data = row.get_ref(2).map_err(err)?.as_blob().map_err(|e| e.to_string())?;
            if data.len() != DIMENSIONS * 4 {
                continue;
            }
            matrix.values.extend(data.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
            matrix.rows.push((row.get(0).map_err(err)?, row.get(3).map_err(err)?, channel));
        }
        matrix.baseline = matrix.values.chunks_exact(DIMENSIONS).map(|v| dot(&self.background, v)).collect();
        self.matrix = Some(matrix);
        Ok(())
    }

    fn embed_query(&mut self, model: &mut dyn Encoder, query: &str) -> Res<Vec<f32>> {
        let hit = self.queries.iter().position(|(q, _)| q == query).and_then(|i| self.queries.remove(i));
        let entry = match hit {
            Some(entry) => entry,
            None => (query.to_owned(), model.encode(Input::Query(query))?),
        };
        let vector = entry.1.clone();
        self.queries.push_front(entry);
        self.queries.truncate(CACHED_QUERIES);
        Ok(vector)
    }

    /// Loads the text model with one real inference, so the first query pays for nothing. Repeats
    /// are answered from the query cache.
    pub fn warm(&mut self, model: &mut dyn Encoder) -> Res<()> {
        self.embed_query(model, "warm")?;
        self.load_matrix()
    }

    pub fn search(&mut self, model: &mut dyn Encoder, query: &str, kind: Option<&Kind>) -> Res<Vec<String>> {
        let kind = kind.map(kind_name);
        let literal = literal(&self.db, query, kind)?;
        self.load_matrix()?;
        if self.matrix.as_ref().is_none_or(|m| m.rows.is_empty()) {
            return Ok(literal);
        }
        // Without a model, keyword results are still useful.
        let Ok(q) = self.embed_query(model, query) else { return Ok(literal) };
        let Some(matrix) = &self.matrix else { return Ok(literal) };
        // Each reference counts once, by how far its best vector clears the minimum.
        let mut best: HashMap<&str, f32> = HashMap::new();
        for (((id, row_kind, _), vector), baseline) in matrix.rows.iter().zip(matrix.values.chunks_exact(DIMENSIONS)).zip(&matrix.baseline) {
            if kind.is_some_and(|k| k != row_kind) {
                continue;
            }
            let excess = dot(&q, vector) - baseline - MINIMUM;
            if excess >= 0.0 {
                let held = best.entry(id).or_insert(excess);
                *held = held.max(excess);
            }
        }
        let floor = best.values().copied().fold(0.0, f32::max) - MARGIN;
        let mut meaning: Vec<(&str, f32)> = best.into_iter().filter(|&(_, excess)| excess >= floor).collect();
        meaning.sort_by_cached_key(|&(id, _)| id_order(id));
        meaning.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut ids = literal;
        let new: Vec<String> = meaning.into_iter().filter(|(id, _)| !ids.iter().any(|k| k == id)).map(|(id, _)| id.to_owned()).collect();
        ids.extend(new);
        Ok(ids)
    }

    /// Keyword search on the worker's own connection.
    pub fn literal(&self, query: &str, kind: Option<&Kind>) -> Res<Vec<String>> {
        literal(&self.db, query, kind.map(kind_name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::Frame;

    /// One-hot vectors: axis 0 for images, the query "forest" and the text "forest"; else axis 1.
    struct Fake(Vec<&'static str>, fn(&Input) -> usize);
    impl Encoder for Fake {
        fn encode(&mut self, input: Input) -> Res<Vec<f32>> {
            self.0.push(match input { Input::Query(_) => "query", Input::Document(_) => "text", Input::Image(_) => "image", Input::Video(_) => "video", Input::Audio(_) => "audio" });
            let mut v = vec![0.0; DIMENSIONS];
            v[(self.1)(&input)] = 1.0;
            Ok(v)
        }
    }
    struct Offline;
    impl Encoder for Offline {
        fn encode(&mut self, _: Input) -> Res<Vec<f32>> { Err("offline".into()) }
    }
    fn open() -> Index { Index::open(Path::new(":memory:")).unwrap() }
    fn by_content() -> Fake { Fake(Vec::new(), |i| match i { Input::Image(_) | Input::Query("forest") | Input::Document("forest") => 0, _ => 1 }) }

    /// The query is axis 0 and the background is axis 1. Content starting "c h" gets a vector with
    /// cosine c to the query and h to the background.
    struct Cosines;
    impl Encoder for Cosines {
        fn encode(&mut self, input: Input) -> Res<Vec<f32>> {
            let content = match input { Input::Document(text) => text, Input::Image(bytes) => std::str::from_utf8(bytes).unwrap(), _ => "1 0" };
            let mut numbers = content.split(' ').map(|n| n.parse::<f32>());
            let (c, h) = (numbers.next().unwrap().unwrap(), numbers.next().unwrap().unwrap());
            let mut v = vec![0.0; DIMENSIONS];
            (v[0], v[1], v[2]) = (c, h, (1.0 - c * c - h * h).sqrt());
            Ok(v)
        }
    }
    /// Indexes (id, kind, text, image) items and searches them.
    fn ranked(items: &[(&str, Kind, &str, &str)], query: &str) -> Vec<String> {
        let mut index = open();
        index.background = vec![0.0; DIMENSIONS];
        index.background[1] = 1.0;
        for (id, kind, text, image) in items {
            let bytes = (!image.is_empty()).then_some(image.as_bytes());
            index.index(&mut Cosines, id, kind, text, bytes, None).unwrap();
        }
        index.search(&mut Cosines, query, None).unwrap()
    }

    #[test]
    fn a_match_is_measured_from_the_vectors_own_baseline() {
        // The hub has the higher cosine, but scores that high on anything.
        let items = [("u-hub", Kind::Note, "0.60 0.57", ""), ("u-flat", Kind::Note, "0.05 0", "")];
        assert!(ranked(&items, "anything").is_empty());
        let items = [("u-hub", Kind::Link, "0.60 0.57", ""), ("u-quiet", Kind::Image, "", "0.20 0")];
        assert_eq!(ranked(&items, "anything"), ["u-quiet"]);
    }

    #[test]
    fn keeps_matches_within_the_margin_of_the_best() {
        // Above baseline by: a 0.21, b 0.24 (its media, not its weaker text), c 0.19, d 0.21.
        let items = [("u-d", Kind::Note, "0.27 0", ""), ("u-a", Kind::Note, "0.27 0", ""), ("u-b", Kind::Image, "0.10 0", "0.30 0"),
            ("u-c", Kind::Note, "0.25 0", "")];
        assert_eq!(ranked(&items, "anything"), ["u-b", "u-a", "u-d"]);
    }

    #[test]
    fn keyword_matches_come_first_and_are_not_repeated() {
        let items = [("u-far", Kind::Note, "0 0 apple", ""), ("u-near", Kind::Note, "0.40 0", ""), ("u-both", Kind::Note, "0.39 0 apple pie", "")];
        assert_eq!(ranked(&items, "apple"), ["u-far", "u-both", "u-near"]);
    }

    #[test]
    fn the_shipped_background_is_one_vector() {
        assert_eq!(open().background.len(), DIMENSIONS);
    }

    #[test]
    fn orders_ids_and_writes_numbers_as_javascript_does() {
        // From Node: [...ids].sort((a, b) => a.localeCompare(b)) and ids.map(String).
        let node = ["u--", "u-0a", "u-1", "u-10", "u-2", "u-a", "u-A", "u-a-1", "u-a1", "u-aa", "u-b", "u-B", "u-desktop-9", "u-ink-x", "u-zZ", "u-Zz"];
        let mut ids = node;
        ids.reverse();
        ids.sort_by_cached_key(|id| id_order(id));
        assert_eq!(ids, node);
        for (n, text) in [(0.0, "0"), (4.0, "4"), (0.5, "0.5"), (2.0001, "2.0001"), (1e-7, "1e-7"), (1.25e-7, "1.25e-7"), (0.000001, "0.000001"),
            (123456789012.0, "123456789012"), (1e21, "1e+21"), (1.5e22, "1.5e+22"), (3.999, "3.999"), (-2.5, "-2.5")] {
            assert_eq!(js_number(n), text);
        }
    }

    #[test]
    fn media_and_note_indexing_edits_filtering_and_removal() {
        let (mut index, mut model) = (open(), by_content());
        for text in ["screenshot", "screenshot", "new thought"] {
            index.index(&mut model, "u-1", &Kind::Image, text, Some(&[42]), None).unwrap();
        }
        assert_eq!(model.0, ["text", "image", "text"]);
        assert_eq!(index.search(&mut model, "forest", None).unwrap(), ["u-1"]);
        assert!(index.search(&mut model, "forest", Some(&Kind::Note)).unwrap().is_empty());
        // The repeated query is not embedded again.
        assert_eq!(model.0, ["text", "image", "text", "query"]);
        index.reconcile(&[]).unwrap();
        assert!(index.search(&mut model, "forest", None).unwrap().is_empty());
    }

    #[test]
    fn keyword_search_needs_no_model_and_takes_punctuation() {
        let mut index = open();
        assert!(index.index(&mut Offline, "u-2", &Kind::Note, "Monday journal", None, None).is_err());
        assert_eq!(index.search(&mut Offline, "\"Mon* journal !", None).unwrap(), ["u-2"]);
        assert!(index.search(&mut Offline, "  ", None).unwrap().is_empty());
    }

    #[test]
    fn an_image_without_text_still_gets_a_media_vector() {
        let (mut index, mut model) = (open(), by_content());
        index.index(&mut model, "u-3", &Kind::Image, " \u{feff} ", Some(&[1]), None).unwrap();
        assert_eq!(model.0, ["image"]);
        assert_eq!(index.search(&mut model, "forest", None).unwrap(), ["u-3"]);
    }

    #[test]
    fn removing_a_soundtrack_removes_the_audio_match() {
        let (mut index, mut model) = (open(), Fake(Vec::new(), |i| usize::from(!matches!(i, Input::Audio(_) | Input::Query(_)))));
        let video = |samples| Video { frames: vec![Frame { bytes: vec![1], timestamp: 0.0 }], duration: 1.0, samples };
        index.index(&mut model, "u-video", &Kind::Video, "waterfall", None, Some(&video(Some(vec![0.25])))).unwrap();
        assert_eq!(index.search(&mut model, "birds", None).unwrap(), ["u-video"]);
        index.index(&mut model, "u-video", &Kind::Video, "waterfall", None, Some(&video(None))).unwrap();
        assert!(index.search(&mut model, "birds", None).unwrap().is_empty());
    }

    fn stale_of(index: &Index, kind: Kind, text: &str) -> bool {
        !index.stale(&[Item { id: "u-1".into(), kind, text: text.into() }]).unwrap().is_empty()
    }

    #[test]
    fn only_missing_changed_or_half_indexed_items_are_stale() {
        let (mut index, mut model) = (open(), by_content());
        assert!(stale_of(&index, Kind::Image, "a"));
        // The note went in without its picture.
        index.index(&mut model, "u-1", &Kind::Image, "a", None, None).unwrap();
        assert!(stale_of(&index, Kind::Image, "a"));
        index.index(&mut model, "u-1", &Kind::Image, "a", Some(&[1]), None).unwrap();
        assert!(!stale_of(&index, Kind::Image, "a"));
        assert!(stale_of(&index, Kind::Image, "b") && stale_of(&index, Kind::Link, "a"));
        // Text that failed to embed after it was saved.
        assert!(index.index(&mut Offline, "u-1", &Kind::Image, "b", None, None).is_err());
        assert!(stale_of(&index, Kind::Image, "b"));
        index.index(&mut model, "u-1", &Kind::Image, " ", None, None).unwrap();
        assert!(!stale_of(&index, Kind::Image, " "));
        index.reconcile(&[]).unwrap();
        assert!(stale_of(&index, Kind::Image, " "));
    }

    #[test]
    fn a_video_stays_stale_until_its_soundtrack_is_in() {
        struct NoAudio;
        impl Encoder for NoAudio {
            fn encode(&mut self, input: Input) -> Res<Vec<f32>> {
                if matches!(input, Input::Audio(_)) { return Err("died".into()); }
                Ok(vec![0.0; DIMENSIONS])
            }
        }
        let video = Video { frames: vec![Frame { bytes: vec![1], timestamp: 0.0 }], duration: 1.0, samples: Some(vec![0.25]) };
        let mut index = open();
        assert!(index.index(&mut NoAudio, "u-1", &Kind::Video, "a", None, Some(&video)).is_err());
        assert!(stale_of(&index, Kind::Video, "a"));
        index.index(&mut by_content(), "u-1", &Kind::Video, "a", None, Some(&video)).unwrap();
        assert!(!stale_of(&index, Kind::Video, "a"));
    }

    #[test]
    fn vectors_from_another_version_are_dropped_and_unstamped_ones_kept() {
        let file = std::env::temp_dir().join(format!("atelier-version-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let mut index = Index::open(&file).unwrap();
        index.index(&mut by_content(), "u-1", &Kind::Image, "a", Some(&[1]), None).unwrap();
        // As a database from before the stamp.
        index.db.pragma_update(None, "user_version", 0).unwrap();
        drop(index);
        let index = Index::open(&file).unwrap();
        assert!(!stale_of(&index, Kind::Image, "a"));
        index.db.pragma_update(None, "user_version", stamp("older")).unwrap();
        drop(index);
        assert!(stale_of(&Index::open(&file).unwrap(), Kind::Image, "a"));
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn upgrading_sends_videos_without_a_soundtrack_once_more() {
        let file = std::env::temp_dir().join(format!("atelier-upgrade-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let video = |samples| Video { frames: vec![Frame { bytes: vec![1], timestamp: 0.0 }], duration: 1.0, samples };
        let mut index = Index::open(&file).unwrap();
        index.index(&mut by_content(), "u-1", &Kind::Video, "a", None, Some(&video(None))).unwrap();
        index.index(&mut by_content(), "u-2", &Kind::Video, "a", None, Some(&video(Some(vec![0.5])))).unwrap();
        index.db.pragma_update(None, "user_version", 0).unwrap();
        drop(index);
        let item = |id: &str| Item { id: id.into(), kind: Kind::Video, text: "a".into() };
        let mut index = Index::open(&file).unwrap();
        assert_eq!(index.stale(&[item("u-1"), item("u-2")]).unwrap(), ["u-1"]);
        index.index(&mut by_content(), "u-1", &Kind::Video, "a", None, Some(&video(None))).unwrap();
        drop(index);
        assert!(Index::open(&file).unwrap().stale(&[item("u-1")]).unwrap().is_empty());
        std::fs::remove_file(file).unwrap();
    }

    /// A database written by the Node worker must not be embedded again.
    #[test]
    fn hashes_match_index_store_cjs() {
        let (mut index, mut model) = (open(), by_content());
        let video = Video { frames: vec![Frame { bytes: vec![1, 2], timestamp: 0.5 }], duration: 4.0, samples: Some(vec![0.25, -0.5]) };
        index.index(&mut model, "u-v", &Kind::Video, "clip", None, Some(&video)).unwrap();
        let mut statement = index.db.prepare("SELECT channel || ':' || hash FROM vectors ORDER BY channel").unwrap();
        let rows: Vec<String> = statement.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(rows, NODE_HASHES);
    }
    const NODE_HASHES: [&str; 3] = include!("../tests/fixtures/node-hashes.rs.txt");
}
