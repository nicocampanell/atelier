import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const MAX_VIDEO_SAMPLES = 6;

export async function sampleVideo(bytes: Buffer, mimeType: string, timestamps?: number[]) {
  const mp4 = mimeType === "video/mp4";
  const validContainer = mp4
    ? bytes.subarray(4, 8).toString("ascii") === "ftyp"
    : bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (!validContainer) return { status: "unsupported", reason: "Video bytes do not match the declared media type." } as const;

  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "atelier-video-"));
    const file = join(directory, mp4 ? "reference.mp4" : "reference.webm");
    await writeFile(file, bytes, { mode: 0o600 });
    // Decode through a fixed local demuxer, without network protocols or MOV external tracks.
    const input = ["-protocol_whitelist", "file", "-f", mp4 ? "mov" : "matroska", ...(mp4 ? ["-enable_drefs", "0"] : [])];
    const options = {
      encoding: "buffer" as const,
      env: { PATH: process.env.PATH },
      signal: AbortSignal.timeout(25_000),
      killSignal: "SIGKILL" as const,
      maxBuffer: 1024 * 1024,
    };
    const probe = await run("ffprobe", [
      "-v", "error", ...input, "-select_streams", "V:0",
      "-show_entries", "stream=duration,width,height:format=duration", "-of", "json", file,
    ], options);
    const metadata = JSON.parse(probe.stdout.toString()) as {
      streams?: Array<{ duration?: string; width: number; height: number }>;
      format?: { duration?: string };
    };
    const stream = metadata.streams?.[0];
    if (!stream?.width || !stream.height) return { status: "unsupported", reason: "This asset has no readable video track." } as const;
    let durationSeconds = Number(stream.duration ?? metadata.format?.duration);
    if (!(Number.isFinite(durationSeconds) && durationSeconds > 0)) {
      // WebM recorded in a browser can omit duration. Estimate it from timestamped packets.
      const packets = await run("ffprobe", [
        "-v", "error", ...input, "-select_streams", "V:0", "-show_entries",
        "packet=pts_time,duration_time", "-of", "csv=p=0", file,
      ], options);
      durationSeconds = packets.stdout.toString().split("\n").reduce((latest, line) => {
        const [pts, duration] = line.split(",").map(Number);
        return Number.isFinite(pts) ? Math.max(latest, pts! + (Number.isFinite(duration) ? duration! : 0)) : latest;
      }, 0);
    }
    if (!durationSeconds) return { status: "unsupported", reason: "This video has no readable duration." } as const;

    const requested = timestamps
      ? [...new Set(timestamps)].sort((a, b) => a - b)
      : Array.from({ length: MAX_VIDEO_SAMPLES }, (_, i) => durationSeconds * i / MAX_VIDEO_SAMPLES);
    const frames: Array<{ seconds: number; requestedSeconds: number; data: string }> = [];
    const unavailableTimestamps: number[] = [];
    for (const requestedSeconds of requested) {
      if (requestedSeconds >= durationSeconds) {
        unavailableTimestamps.push(requestedSeconds);
        continue;
      }
      const { stdout, stderr } = await run("ffmpeg", [
        "-hide_banner", "-nostdin", "-loglevel", "info", "-copyts", "-start_at_zero",
        ...input, "-ss", requestedSeconds.toFixed(6), "-threads", "1", "-max_pixels", "16777216",
        "-i", file, "-map", "0:V:0", "-an", "-sn", "-dn",
        "-filter_threads", "1", "-vf", "showinfo,scale=720:720:force_original_aspect_ratio=decrease",
        "-frames:v", "1", "-threads", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1",
      ], options);
      const timestamp = stderr.toString().match(/Parsed_showinfo[^\n]*\bpts_time:\s*([-+\d.eE]+)/)?.[1];
      const seconds = Number(timestamp);
      if (stdout.length === 0 || !Number.isFinite(seconds)) {
        unavailableTimestamps.push(requestedSeconds);
        continue;
      }
      frames.push({ seconds, requestedSeconds, data: stdout.toString("base64") });
    }
    if (!frames.length) {
      return { status: "unavailable", reason: "No frame could be read at the requested times.", durationSeconds, unavailableTimestamps } as const;
    }
    return { status: "available", durationSeconds, frames, unavailableTimestamps } as const;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const reason = code === "ENOENT"
      ? "Video inspection requires ffmpeg and ffprobe on the Atelier MCP server's PATH."
      : code === "ABORT_ERR"
        ? "Video inspection exceeded the decoding time limit."
        : "Could not decode this video.";
    return { status: "unavailable", reason } as const;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
