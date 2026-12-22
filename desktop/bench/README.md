# Tauri pilot vs Electron: launch, idle and size

Measured 2026-12-21 on a Mac16,12 (Apple silicon, 10 cores, 16 GB, macOS 26 / Darwin 25.3), on AC power.
Run with `node desktop/bench/bench.mjs 5` (about 17 minutes). Raw data: `results.json`.

## Results (medians of 5 alternating launches)

| Metric | Tauri pilot | Electron | Tauri vs Electron |
|---|---|---|---|
| Idle footprint at 60 s, all processes | 105.2 MB | 312.6 MB | -66% (first pass -66%) |
| Installed size | 182.3 MB | 725.6 MB | -75% |
| First on-screen window | 0.57 s | 0.91 s | -37% (first pass -34%), favours Tauri, see below |
| Tauri CPU settled vs Electron first window | 0.85 s | 0.91 s | -6% (first pass **+11%**) |
| Idle CPU, 60 to 90 s | 0.03% | 28.5% | not like for like, see below |
| Processes | 5 | 5 | |

Model cache: 481.8 MB, shared by both apps and excluded from installed size.

Load average (1 min) at launch: 2.1 to 4.3 in the reported pass, 3.2 to 9.1 in the first pass
(`run1-*` entries). The 15 min average was 5 to 14, so the Mac had been much busier shortly before.

## Proposed gate in TAURI.md

| Condition | Verdict |
|---|---|
| At least 25% less idle footprint | Met on these screens. **Not yet shown for equal screens.** |
| Smaller bundle | Met |
| No more than 10% worse launch | Met on first window. Inconclusive for content: -6% and +11% on the conservative proxy |
| No more than 10% worse frame times | Not measured |

This is not proof of savings. TAURI.md says not to compare a feature-incomplete pilot with full
Electron as proof, and that applies here.

## What each app was showing

- **Tauri:** the signed-out sign-in screen (fresh WebKit store). A static page.
- **Electron:** the board overview of an empty, fresh profile. Its "New board" tile runs two
  infinite CSS animations (`paint-a`, `paint-b`).
- No screenshots were possible (no Screen Recording permission), so the screens are inferred from
  the code paths and the clean profiles.

## Caveats

- **Different screens.** The animation is the likely cause of Electron's idle CPU (GPU process about
  15%, renderer about 14%), though this was not isolated by turning it off. The same rule is in the
  current renderer (`web/src/boards/boards.css`), so a signed-in Tauri overview may also use CPU and
  more memory.
- **GPU memory drives the difference.** Electron's GPU process was about 199 MB, Tauri's about 14 MB.
  Without both GPU processes the medians are about 91 MB vs 115 MB, only -20%.
- In one first-pass launch Electron was quiet (0.3% CPU) and used 231 MB (GPU 114 MB). Against that
  single sample Tauri is about -54%. Why that launch was quiet is unknown.
- **Windows were not visible while idle.** In the reported pass the window was fully hidden behind
  other windows, or the screen was locked, at both 60 s and 90 s. WebKit and Chromium may throttle
  differently. Visibility was not recorded in the first pass.
- **Launch signals differ.** Electron orders its window in on `ready-to-show` (content painted).
  Tauri shows it before the web content paints. "CPU settled" (first 1 s under 0.05 CPU-seconds
  across all processes) is an upper bound for Tauri content, and Electron never settled within 45 s,
  so neither row is an exact match. "Cold" means no running process; OS file caches were warm, after
  one discarded warm-up launch per app.
- **Electron build.** A copy of the installed `/Applications/Atelier.app` (Dec 15). Its main-process
  `.cjs` files match `desktop/` today; its renderer is older than the pilot's.
- **Electron capture monitor was off** (`--no-capture-monitor`), so no global shortcuts and no
  `atelier-capture` helper. This slightly favours Electron.
- **The pilot is incomplete:** no capture, notch, global shortcuts or local indexing while signed out.
- Electron's size includes 471 MB of `ai/` with its dependencies; the pilot ships a trimmed worker.
  Part of the size gap is packaging, not the runtime.
- Not measured: post-search memory, signed-in state, 500-item board, pan/zoom, drawing, capture,
  frame times.

## Method

- Both apps were copied to a temp dir, given benchmark-only bundle ids, ad-hoc re-signed and opened
  through LaunchServices without activation. Tauri's binary is the release bundle's, so its WebKit
  store went to `com.atelier.bench.tauri`, not the pilot's.
- Electron's copy also got the name `AtelierBench` and a `setPath('userData', tempDir)` guard ahead
  of `main.cjs`. `app.getPath('userData')` already equalled the temp dir from `--user-data-dir` alone.
- Processes: every pid whose responsible pid (`responsibility_get_pid_responsible_for_pid`) is the
  app, plus its descendants. This picks up the WebKit WebContent, GPU, Networking and audio XPC
  services, which are parented to launchd.
- Footprint: `proc_pid_rusage` `ri_phys_footprint` summed per pid, cross-checked with
  `/usr/bin/footprint` (medians within 2 MB). CPU: change in user+system time over 30 s, as a
  percentage of one core.
- Isolation: size and mtime of every entry under the real `Atelier` profile and the pilot's
  Application Support and WebKit folders were the same before and after (0 changes).
- Each launched process was stopped by pid and checked gone. Temp copies, profiles and benchmark
  data stores were removed.
