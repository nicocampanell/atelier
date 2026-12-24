//! Image patches and the log-mel front end, ported from Transformers.js 4.3.1 with sharp.
//! Stored vectors are only comparable if these stay numerically close; see the golden tests.
use image::{ColorType, DynamicImage, ImageDecoder, ImageReader, RgbImage};
use realfft::RealFftPlanner;

use crate::Res;

pub const PATCH: usize = 16;
/// Patches merged into one soft token along each side.
const POOL: usize = 3;
pub const PATCH_DIM: usize = PATCH * PATCH * 3;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Upright 8-bit sRGB. Alpha is dropped, not composited, as `RawImage.rgb()` does.
pub fn decode(bytes: &[u8]) -> Res<RgbImage> {
    let mut decoder = ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().map_err(err)?.into_decoder().map_err(err)?;
    let icc = decoder.icc_profile().map_err(err)?;
    let orientation = decoder.orientation().map_err(err)?;
    let colour = matches!(decoder.color_type(), ColorType::Rgb8 | ColorType::Rgba8 | ColorType::Rgb16 | ColorType::Rgba16);
    let mut image = DynamicImage::from_decoder(decoder).map_err(err)?;
    image.apply_orientation(orientation);
    let mut rgb = image.into_rgb8();
    if let Some(icc) = icc.filter(|_| colour) {
        to_srgb(&icc, &mut rgb);
    }
    Ok(rgb)
}

/// libvips converts an embedded profile to sRGB. A profile that cannot be read is ignored.
fn to_srgb(icc: &[u8], image: &mut RgbImage) {
    use lcms2::{Intent, PixelFormat, Profile, Transform};
    let Ok(source) = Profile::new_icc(icc) else { return };
    let Ok(transform) = Transform::<[u8; 3], [u8; 3]>::new(&source, PixelFormat::RGB_8, &Profile::new_srgb(), PixelFormat::RGB_8, Intent::Perceptual) else { return };
    for pixel in image.pixels_mut() {
        let mut converted = [pixel.0];
        transform.transform_pixels(&[pixel.0], &mut converted);
        pixel.0 = converted[0];
    }
}

/// Aspect-preserving (height, width) in multiples of 48 within the patch budget.
fn target(height: usize, width: usize, max_patches: usize) -> Res<(usize, usize)> {
    let factor = ((max_patches * PATCH * PATCH) as f64 / (height * width) as f64).sqrt();
    let side = POOL * PATCH;
    let scaled = |v: usize| (factor * v as f64 / side as f64).floor() as usize * side;
    let (h, w) = (scaled(height), scaled(width));
    let max_side = max_patches / (POOL * POOL) * side;
    match (h, w) {
        (0, 0) => Err("image too small for one token".into()),
        (0, _) => Ok((side, (width / height * side).min(max_side))),
        (_, 0) => Ok(((height / width * side).min(max_side), side)),
        _ => Ok((h, w)),
    }
}

fn cubic(x: f64) -> [f64; 4] {
    let (x2, x3) = (x * x, x * x * x);
    [-0.5 * x3 + x2 - 0.5 * x, 1.5 * x3 - 2.5 * x2 + 1.0, -1.5 * x3 + 2.0 * x2 + 0.5 * x, 0.5 * x3 - 0.5 * x2]
}

/// libvips weighs 8-bit pixels with 12-bit fixed point, rounding after each pass.
const SHIFT: u32 = 12;

fn rounded(sum: i32) -> i32 {
    (sum + (1 << (SHIFT - 1))) >> SHIFT
}

/// For each output coordinate, the source pixels it samples and their weights. libvips affine
/// "bicubic": corner aligned Catmull-Rom without antialiasing, offsets in 1/64, zero outside.
fn taps(source: usize, out: usize) -> Vec<[(usize, i32); 4]> {
    let scale = out as f64 / source as f64;
    (0..out)
        .map(|i| {
            let at = i as f64 / scale;
            let base = at.floor();
            let weights = cubic(((at - base) * 64.0).round() / 64.0);
            std::array::from_fn(|k| {
                let index = base as isize + k as isize - 1;
                if (0..source as isize).contains(&index) { (index as usize, (weights[k] * (1 << SHIFT) as f64) as i32) } else { (0, 0) }
            })
        })
        .collect()
}

/// Bit for bit what `sharp().affine()` produces.
fn resize(image: &RgbImage, tw: usize, th: usize) -> Vec<u8> {
    let (w, h) = (image.width() as usize, image.height() as usize);
    let src = image.as_raw();
    let (columns, rows) = (taps(w, tw), taps(h, th));
    let mut out = vec![0u8; tw * th * 3];
    for (line, row) in out.chunks_exact_mut(tw * 3).zip(&rows) {
        for (pixel, column) in line.chunks_exact_mut(3).zip(&columns) {
            for c in 0..3 {
                let sum: i32 = row.iter().map(|&(y, wy)| wy * rounded(column.iter().map(|&(x, wx)| wx * src[(y * w + x) * 3 + c] as i32).sum())).sum();
                pixel[c] = rounded(sum).clamp(0, 255) as u8;
            }
        }
    }
    out
}

/// Appends one image's padded patches and [column, row] positions (-1 past the image).
pub fn patches(image: &RgbImage, max_patches: usize, pixels: &mut Vec<f32>, positions: &mut Vec<i64>) -> Res<()> {
    let (width, height) = (image.width() as usize, image.height() as usize);
    let (th, tw) = target(height, width, max_patches)?;
    let (columns, rows) = (tw / PATCH, th / PATCH);
    if columns * rows > max_patches {
        return Err("image exceeds the patch budget".into());
    }
    let resized = if (tw, th) == (width, height) { None } else { Some(resize(image, tw, th)) };
    let rgb = resized.as_deref().unwrap_or(image.as_raw());
    let (first_pixel, first_position) = (pixels.len(), positions.len());
    pixels.reserve(max_patches * PATCH_DIM);
    for r in 0..rows {
        for c in 0..columns {
            for dy in 0..PATCH {
                let start = ((r * PATCH + dy) * tw + c * PATCH) * 3;
                pixels.extend(rgb[start..start + PATCH * 3].iter().map(|&v| (v as f64 * 0.00392156862745098) as f32));
            }
            positions.extend([c as i64, r as i64]);
        }
    }
    pixels.resize(first_pixel + max_patches * PATCH_DIM, 0.0);
    positions.resize(first_position + max_patches * 2, -1);
    Ok(())
}

pub const MEL_BINS: usize = 128;
const WINDOW: usize = 320;
const HOP: usize = 160;
const FFT: usize = 512;

pub struct Mel {
    /// [frames × 128]
    pub features: Vec<f32>,
    /// A frame is valid only while all its samples are real audio.
    pub mask: Vec<bool>,
}

impl Mel {
    /// The encoder keeps every fourth frame.
    pub fn tokens(&self) -> usize {
        self.mask.iter().step_by(4).filter(|valid| **valid).count()
    }
}

/// HTK triangular filters over the 257 FFT bins.
fn filters() -> Vec<[f32; FFT / 2 + 1]> {
    let to_mel = |f: f64| 2595.0 * (1.0 + f / 700.0).log10();
    let step = (to_mel(8000.0) - to_mel(0.0)) / (MEL_BINS + 1) as f64;
    let centres: Vec<f64> = (0..MEL_BINS + 2).map(|i| 700.0 * (10f64.powf((to_mel(0.0) + step * i as f64) / 2595.0) - 1.0)).collect();
    (0..MEL_BINS)
        .map(|i| {
            std::array::from_fn(|j| {
                let f = j as f64 * (8000.0 / (FFT / 2) as f64);
                let down = -(centres[i] - f) / (centres[i + 1] - centres[i]);
                let up = (centres[i + 2] - f) / (centres[i + 2] - centres[i + 1]);
                down.min(up).max(0.0) as f32
            })
        })
        .collect()
}

/// 16 kHz mono to log-mel with semicausal padding, as Gemma4AudioFeatureExtractor does.
pub fn log_mel(samples: &[f32]) -> Res<Mel> {
    if samples.iter().any(|s| !s.is_finite()) {
        return Err("invalid samples".into());
    }
    let padded = samples.len().next_multiple_of(128);
    let mut wave = vec![0.0f64; HOP + padded];
    for (to, from) in wave[HOP..].iter_mut().zip(samples) {
        *to = *from as f64;
    }
    if wave.len() < WINDOW + 1 {
        return Err("audio too short".into());
    }
    let frames = (wave.len() - (WINDOW + 1)) / HOP + 1;
    let window: Vec<f64> = (0..WINDOW).map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / WINDOW as f64).cos()).collect();
    let fft = RealFftPlanner::<f64>::new().plan_fft_forward(FFT);
    let (mut input, mut spectrum) = (fft.make_input_vec(), fft.make_output_vec());
    let filters = filters();
    let mut features = vec![0.0f32; frames * MEL_BINS];
    let mut mask = vec![false; frames];
    for (i, row) in features.chunks_exact_mut(MEL_BINS).enumerate() {
        mask[i] = i * HOP + HOP < samples.len();
        if !mask[i] {
            continue;
        }
        input.fill(0.0);
        for ((to, from), w) in input.iter_mut().zip(&wave[i * HOP..]).zip(&window) {
            *to = from * w;
        }
        fft.process(&mut input, &mut spectrum).map_err(err)?;
        let magnitude: [f32; FFT / 2 + 1] = std::array::from_fn(|j| (spectrum[j].norm_sqr() as f32 as f64).sqrt() as f32);
        for (value, filter) in row.iter_mut().zip(&filters) {
            let energy: f32 = filter.iter().zip(&magnitude).map(|(a, b)| a * b).sum();
            *value = ((energy as f64 + 0.001) as f32 as f64).ln() as f32;
        }
    }
    Ok(Mel { features, mask })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resize_matches_sharp_on_a_known_row() {
        // sharp(raw 4x4 ramp).affine([1.5, 0, 0, 1.5], {interpolator: 'bicubic'}), first channel.
        let image = RgbImage::from_fn(4, 4, |x, y| image::Rgb([(x * 60 + y * 15) as u8; 3]));
        let out: Vec<u8> = resize(&image, 6, 6).iter().step_by(3).copied().collect();
        assert_eq!(out, SHARP_RAMP);
    }
    const SHARP_RAMP: [u8; 36] = include!("../tests/fixtures/sharp-ramp.rs.txt");

    #[test]
    fn targets_match_the_processor() {
        assert_eq!(target(240, 360, 2520).unwrap(), (624, 960));
        assert_eq!(target(1, 4000, 2520).unwrap(), (48, 280 * 48));
        assert!(target(4000, 4000, 2520).is_ok());
    }
}
