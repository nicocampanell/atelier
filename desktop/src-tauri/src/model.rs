//! EmbeddingGemma 2 on ONNX Runtime. Each modality's session loads on first use.
use std::path::PathBuf;

use ort::{memory::Allocator, session::{builder::AutoDevicePolicy, Session}, value::Tensor};
use tokenizers::Tokenizer;

use crate::{media, Res};

pub const DIMENSIONS: usize = 768;
const HIDDEN: usize = 512;
const MODEL: &str = "Library/Caches/Atelier/embeddinggemma-2/onnx-community/embeddinggemma-2-ONNX/daa72c51243991dfcaf9f9137d2c573d8f7790c0";
const BOS: i64 = 2;
const EOS: i64 = 1;
const BOI: i64 = 255999;
const BOA: i64 = 256000;
const IMAGE: i64 = 258880;
const AUDIO: i64 = 258881;
const EOI: i64 = 258882;
const EOA: i64 = 258883;
const VIDEO: i64 = 258884;
const IMAGE_PATCHES: usize = 2520;
const FRAME_PATCHES: usize = 1260;

pub enum Input<'a> {
    Query(&'a str),
    Document(&'a str),
    Image(&'a [u8]),
    Video(Vec<&'a [u8]>),
    Audio(&'a [f32]),
}

/// What the index needs from a model, so its tests can run without one.
pub trait Encoder {
    fn encode(&mut self, input: Input) -> Res<Vec<f32>>;
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Parsing the 32 MB tokenizer leaves freed pages counted against the process.
fn release_freed_memory() {
    extern "C" {
        fn malloc_zone_pressure_relief(zone: *mut std::ffi::c_void, goal: usize) -> usize;
    }
    // A null zone means every zone; a zero goal means as much as possible.
    unsafe { malloc_zone_pressure_relief(std::ptr::null_mut(), 0) };
}

/// JavaScript's `\s`, which differs from `char::is_whitespace` in two places.
pub fn js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn prompt(prefix: &str, text: &str) -> Res<String> {
    let value = text.split(js_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    if value.is_empty() {
        return Err("empty text".into());
    }
    Ok(format!("{prefix}{value}"))
}

fn normalize(values: &[f32]) -> Res<Vec<f32>> {
    let length = values.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>().sqrt();
    if values.len() != DIMENSIONS || !length.is_finite() || length == 0.0 {
        return Err("invalid model output".into());
    }
    Ok(values.iter().map(|&v| (v as f64 / length) as f32).collect())
}

fn features(values: Vec<f32>) -> Res<Tensor<f32>> {
    if values.is_empty() {
        Tensor::<f32>::new(&Allocator::default(), [0usize, HIDDEN]).map_err(err)
    } else {
        Tensor::from_array(([values.len() / HIDDEN, HIDDEN], values)).map_err(err)
    }
}

pub struct Model {
    dir: PathBuf,
    env: ort::environment::Environment,
    tokenizer: Option<Tokenizer>,
    text: Option<Session>,
    vision: Option<Session>,
    audio: Option<Session>,
}

impl Model {
    pub fn new() -> Res<Self> {
        let home = std::env::var_os("HOME").ok_or("no HOME")?;
        let env = ort::init().build().map_err(err)?;
        Ok(Self { dir: PathBuf::from(home).join(MODEL), env, tokenizer: None, text: None, vision: None, audio: None })
    }

    /// A vision or audio encoder is resident, which is most of the worker's memory.
    pub fn heavy(&self) -> bool {
        self.vision.is_some() || self.audio.is_some()
    }

    /// `prepack` rearranges quantized weights for the CPU kernels. It keeps text queries about three
    /// times faster, but in the media encoders it doubles image time and costs memory.
    fn session(env: &ort::environment::Environment, path: PathBuf, prepack: bool) -> Res<Session> {
        // Without this ONNX Runtime picks CoreML, which rejects the empty feature tensors.
        let mut builder = Session::builder(env).map_err(err)?.with_auto_device(AutoDevicePolicy::PreferCPU).map_err(err)?;
        // The pattern planner holds on to about 200 MB here and saves no time.
        builder = builder.with_memory_pattern(false).map_err(err)?;
        if !prepack {
            builder = builder.with_config_entry("session.disable_prepacking", "1").map_err(err)?;
        }
        builder.commit_from_file(path).map_err(err)
    }

    /// Loads what a text query needs, the tokenizer beside the session.
    pub fn load_text(&mut self) -> Res<()> {
        if self.tokenizer.is_some() && self.text.is_some() {
            return Ok(());
        }
        std::thread::scope(|scope| {
            let tokenizer = self.tokenizer.is_none().then(|| {
                let path = self.dir.join("tokenizer.json");
                scope.spawn(move || Tokenizer::from_file(path).map_err(err))
            });
            if self.text.is_none() {
                self.text = Some(Self::session(&self.env, self.dir.join("onnx/model_q4.onnx"), true)?);
            }
            if let Some(handle) = tokenizer {
                self.tokenizer = Some(handle.join().map_err(|_| "tokenizer failed")??);
            }
            Ok::<_, String>(())
        })?;
        release_freed_memory();
        Ok(())
    }

    pub fn token_ids(&self, prompt: &str) -> Res<Vec<i64>> {
        let encoding = self.tokenizer.as_ref().ok_or("no tokenizer")?.encode(prompt, true).map_err(err)?;
        let mut ids: Vec<i64> = encoding.get_ids().iter().map(|&id| id as i64).collect();
        // Transformers.js cuts after adding the special tokens, dropping EOS. Match it.
        ids.truncate(2048);
        Ok(ids)
    }

    fn run(&mut self, ids: Vec<i64>, image: Vec<f32>, video: Vec<f32>, audio: Vec<f32>) -> Res<Vec<f32>> {
        self.load_text()?;
        let n = ids.len();
        let out = self.text.as_mut().ok_or("no model")?.run(ort::inputs![
            "input_ids" => Tensor::from_array(([1, n], ids)).map_err(err)?,
            "attention_mask" => Tensor::from_array(([1, n], vec![1i64; n])).map_err(err)?,
            "image_features" => features(image)?,
            "video_features" => features(video)?,
            "audio_features" => features(audio)?,
        ]).map_err(err)?;
        normalize(out["sentence_embedding"].try_extract_tensor::<f32>().map_err(err)?.1)
    }

    fn text(&mut self, prompt: &str) -> Res<Vec<f32>> {
        self.load_text()?;
        let ids = self.token_ids(prompt)?;
        self.run(ids, Vec::new(), Vec::new(), Vec::new())
    }

    /// Soft tokens for equally budgeted images, and how many each produced. One image per run:
    /// batching frames costs hundreds of megabytes that stay held, and saves no time.
    fn see(&mut self, images: &[&[u8]], budget: usize) -> Res<(Vec<f32>, usize)> {
        if self.vision.is_none() {
            self.vision = Some(Self::session(&self.env, self.dir.join("onnx/vision_encoder_q4.onnx"), false)?);
        }
        let vision = self.vision.as_mut().ok_or("no vision model")?;
        let (mut values, mut each) = (Vec::new(), None);
        for bytes in images {
            let (mut pixels, mut positions) = (Vec::new(), Vec::new());
            media::patches(&media::decode(bytes)?, budget, &mut pixels, &mut positions)?;
            let tokens = positions.chunks_exact(2).filter(|p| p[0] >= 0).count() / 9;
            // Frames of one video share a size; Transformers.js fails on a mix too.
            if *each.get_or_insert(tokens) != tokens {
                return Err("frames differ in size".into());
            }
            let out = vision.run(ort::inputs![
                "pixel_values" => Tensor::from_array(([1, budget, media::PATCH_DIM], pixels)).map_err(err)?,
                "pixel_position_ids" => Tensor::from_array(([1, budget, 2], positions)).map_err(err)?,
            ]).map_err(err)?;
            let features = out["image_features"].try_extract_tensor::<f32>().map_err(err)?.1;
            if features.len() != tokens * HIDDEN {
                return Err("unexpected image feature count".into());
            }
            values.extend_from_slice(features);
        }
        Ok((values, each.ok_or("no images")?))
    }

    fn hear(&mut self, samples: &[f32]) -> Res<Vec<f32>> {
        let mel = media::log_mel(samples)?;
        let (frames, expected) = (mel.mask.len(), mel.tokens());
        if self.audio.is_none() {
            self.audio = Some(Self::session(&self.env, self.dir.join("onnx/audio_encoder_q4.onnx"), false)?);
        }
        let out = self.audio.as_mut().ok_or("no audio model")?.run(ort::inputs![
            "input_features" => Tensor::from_array(([1, frames, media::MEL_BINS], mel.features)).map_err(err)?,
            "input_features_mask" => Tensor::from_array(([1, frames], mel.mask)).map_err(err)?,
        ]).map_err(err)?;
        let values = out["audio_features"].try_extract_tensor::<f32>().map_err(err)?.1.to_vec();
        if values.len() != expected * HIDDEN {
            return Err("unexpected audio feature count".into());
        }
        Ok(values)
    }
}

/// BOS, then `count` blocks of open, `n` placeholders, close, then EOS.
fn media_ids(open: i64, token: i64, close: i64, n: usize, count: usize) -> Vec<i64> {
    let mut ids = vec![BOS];
    for _ in 0..count {
        ids.push(open);
        ids.extend(std::iter::repeat_n(token, n));
        ids.push(close);
    }
    ids.push(EOS);
    ids
}

impl Encoder for Model {
    fn encode(&mut self, input: Input) -> Res<Vec<f32>> {
        match input {
            Input::Query(text) => self.text(&prompt("task: search result | query: ", text)?),
            Input::Document(text) => self.text(&prompt("title: none | text: ", text)?),
            Input::Image(bytes) => {
                let (values, n) = self.see(&[bytes], IMAGE_PATCHES)?;
                self.run(media_ids(BOI, IMAGE, EOI, n, 1), values, Vec::new(), Vec::new())
            }
            Input::Video(frames) => {
                let (values, n) = self.see(&frames, FRAME_PATCHES)?;
                let vector = self.run(media_ids(BOI, VIDEO, EOI, n, frames.len()), Vec::new(), values, Vec::new())?;
                // The Node pipeline averages batches and normalizes again.
                normalize(&vector)
            }
            Input::Audio(samples) => {
                let values = self.hear(samples)?;
                let n = values.len() / HIDDEN;
                self.run(media_ids(BOA, AUDIO, EOA, n, 1), Vec::new(), Vec::new(), values)
            }
        }
    }
}
