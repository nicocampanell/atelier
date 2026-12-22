# Atelier iterations — 2026-12-05

Criteria revision 1. Scope: copy selected canvas items to chat (C1), optional bullet titles (C2), selected page text capture (C3), freestanding scalable text with three size controls (C4), board covers (C5). Later: sharing, drawing, AI selection actions. Keep existing direction and user data. Each feature needs relevant checks; UI requires interaction verification. Separate observed results from hypotheses.

Baseline: existing uncommitted video changes in extension/entrypoints/background.ts, extension/lib/contracts.ts, extension/utils/pipeline.ts; untracked atelier-video, atelier-visual-search and docs/portfolio-case-study.md. Preserve them.

Work: canvas agent owns canvas interactions; capture agent owns extension, preserving baseline; covers agent owns board listing and shared board state coordinated with canvas. Root owns integration and Notion record. Criteria and acceptance pending independent review.

## 2026-12-07 resume

Implementation for C1–C5 is in the working tree. Focused web + extension tests pass. Prior isolated UI check passed C1/C2/C4/C5. Evidence draft: `evidence.md`. Notion CLI auth still revoked — publish evidence into [Iterations](https://app.notion.com/p/Iterations-42d87197863681af9391f40abca0993e) after Composio is restored. Remaining: one manual Chrome check for C3 toolbar capture.
