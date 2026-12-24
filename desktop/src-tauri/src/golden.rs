//! Parity with the Node pipeline, against tests/fixtures/golden.json (written by
//! desktop/bench/inference-golden.mjs). Needs the cached model; skips without it.
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

use crate::{index::Index, inference::{Frame, Kind, Video}, media, model::{Encoder, Input, Model}};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}
fn read(name: &str) -> Vec<u8> {
    std::fs::read(fixture(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}
fn floats(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
}
fn packed(value: &Value) -> Vec<f32> {
    floats(&STANDARD.decode(value.as_str().unwrap()).unwrap())
}
fn cosine(a: &[f32], b: &[f32]) -> f64 {
    let dot = |x: &[f32], y: &[f32]| x.iter().zip(y).map(|(p, q)| *p as f64 * *q as f64).sum::<f64>();
    assert_eq!(a.len(), b.len());
    dot(a, b) / (dot(a, a) * dot(b, b)).sqrt()
}

#[test]
fn matches_the_node_pipeline() {
    let golden: Value = serde_json::from_slice(&read("golden.json")).unwrap();
    let library: Value = serde_json::from_slice(&read("library.json")).unwrap();
    let samples = floats(&read("audio.f32"));

    // The mel front end needs no model.
    for case in golden["mel"].as_array().unwrap() {
        let mel = media::log_mel(&samples[..case["length"].as_u64().unwrap() as usize]).unwrap();
        let expected = packed(&case["features"]);
        assert_eq!(mel.mask.len() as u64, case["frames"].as_u64().unwrap());
        assert_eq!(mel.mask.iter().map(|&v| if v { '1' } else { '0' }).collect::<String>(), case["mask"].as_str().unwrap());
        assert_eq!(mel.tokens() as u64, case["tokens"].as_u64().unwrap());
        assert_eq!(mel.features.len(), expected.len());
        let worst = mel.features.iter().zip(&expected).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
        println!("mel {} samples: max difference {worst:.2e}", case["length"]);
        assert!(worst < 1e-4);
    }

    let mut model = Model::new().unwrap();
    if model.load_text().is_err() {
        println!("SKIPPED: the model is not cached");
        return;
    }
    let mut worst_text = 1.0f64;
    for case in golden["texts"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let input = if case["task"] == "query" { Input::Query(text) } else { Input::Document(text) };
        let vector = model.encode(input).unwrap();
        let cos = cosine(&vector, &packed(&case["vector"]));
        worst_text = worst_text.min(cos);
        let value = text.split(crate::model::js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
        let prefix = if case["task"] == "query" { "task: search result | query: " } else { "title: none | text: " };
        let ids: Vec<i64> = case["ids"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
        assert_eq!(model.token_ids(&format!("{prefix}{value}")).unwrap(), ids, "token ids for {:.60}", text);
    }
    println!("text: {} cases, identical token ids, min cos {worst_text:.8}", golden["texts"].as_array().unwrap().len());
    assert!(worst_text >= 0.99999);

    let check = |label: &str, vector: Vec<f32>, expected: &Value| {
        let cos = cosine(&vector, &packed(expected));
        println!("{label}: cos {cos:.7}");
        assert!(cos >= 0.9999, "{label}: {cos}");
    };
    for case in golden["images"].as_array().unwrap() {
        let file = case["file"].as_str().unwrap();
        check(file, model.encode(Input::Image(&read(file))).unwrap(), &case["vector"]);
    }
    let items = library["library"].as_array().unwrap();
    let clip = items.iter().find(|i| i["kind"] == "video").unwrap();
    let frames: Vec<Frame> = clip["frames"].as_array().unwrap().iter()
        .map(|f| Frame { bytes: read(f["file"].as_str().unwrap()), timestamp: f["timestamp"].as_f64().unwrap() }).collect();
    check("video", model.encode(Input::Video(frames.iter().map(|f| f.bytes.as_slice()).collect())).unwrap(), &golden["video"]);
    check("audio", model.encode(Input::Audio(&samples)).unwrap(), &golden["audio"]);

    // The same library indexed here must rank every query as Node did.
    let mut index = Index::open(Path::new(":memory:")).unwrap();
    let video = Video { frames, duration: clip["duration"].as_f64().unwrap(), samples: Some(samples) };
    for item in items {
        let text = |key: &str| item[key].as_str().unwrap();
        let kind: Kind = serde_json::from_value(item["kind"].clone()).unwrap();
        let bytes = matches!(kind, Kind::Image).then(|| read(text("file")));
        let clip = matches!(kind, Kind::Video).then_some(&video);
        index.index(&mut model, text("id"), &kind, text("text"), bytes.as_deref(), clip).unwrap();
    }
    let mut different = Vec::new();
    let rankings = golden["rankings"].as_array().unwrap();
    for case in rankings {
        let kind: Option<Kind> = serde_json::from_value(case["kind"].clone()).unwrap();
        let mut top = index.search(&mut model, case["query"].as_str().unwrap(), kind.as_ref()).unwrap();
        top.truncate(10);
        if serde_json::json!(top) != case["top"] {
            different.push(format!("{} {}: {top:?} != {}", case["query"], case["kind"], case["top"]));
        }
    }
    println!("rankings: {} of {} identical top 10", rankings.len() - different.len(), rankings.len());
    assert!(different.is_empty(), "{}", different.join("\n"));
}
