# Atelier iterations — evidence

Date: 2026-12-07  
Notion target: [Iterations](https://app.notion.com/p/Iterations-42d87197863681af9391f40abca0993e)  
Scope: C1–C5 only. Later-stage ideas (sharing, drawing, AI highlight actions) left out.

## Status

| ID | Feature | Code | Automated checks | UI interaction |
| --- | --- | --- | --- | --- |
| C1 | Copy selected canvas items as chat-ready text | Done | `web/src/canvas/copySelection.test.ts` | Passed: Cmd-C clipboard held two selected refs + tags |
| C2 | Title-optional notes / bullets; multiline body | Done | `web/src/refs/actions.test.ts` optional titles | Passed: titleless multiline note renders and persists |
| C3 | Capture selected webpage text via extension | Done | `extension/tests/pipeline.test.ts`, `background.test.ts` | Manual Chrome toolbar still needed once |
| C4 | Freestanding scalable canvas text + 3 size presets | Done | store/actions coverage for `textStyle` | Passed: create, size buttons, drag-scale, reload |
| C5 | Board covers from board images | Done (local only) | `web/src/state/boards.test.ts` | Passed: set / replace / reload / remove |

## Known ceilings

- Board covers stay in browser local board state; they are intentionally not synced to the server (`setCover` excluded from dirty sync). Cross-device covers need a server field later.
- Selected-text capture saves as a note body. Source URL retention for text-only saves was left open in the original brief.
- Extension iframe edge cases (stale unfocused frame selection) have unit coverage; installed-Chrome verification is still manual.

## Verification log

- 2026-12-06: isolated browser UI script reported C1, C2, C4, C5 pass (`/tmp/atelier-iterations-ui.log`).
- 2026-12-06: full web suite 193/193 with local API target.
- 2026-12-07: re-ran focused web (84) and extension (62) tests — all passed.
- 2026-12-07: BoardPreview now hides empty note titles to match canvas blocks.
- 2026-12-07 verification loop (roadmap-requested C1–C5):
  - web suite 193/193
  - extension suite 62/62 (includes text-capture + iframe focus regressions)
  - isolated UI on `127.0.0.1:4319` via `verify-ui.cjs`: C1, C2, C4, C5 PASS; C3 marked extension-tested / Chrome-toolbar still manual
  - results: `/tmp/atelier-iterations-verify-results.json`, screenshot `/tmp/atelier-iterations-verify-board.png`

## Portfolio notes

These iterations tighten the capture → arrange → reuse loop: selection becomes pasteable context for agents (C1), notes stop forcing titles (C2), writing can start from a page highlight (C3), canvas text can sit without a card (C4), and boards can carry a visual identity on the overview (C5).
