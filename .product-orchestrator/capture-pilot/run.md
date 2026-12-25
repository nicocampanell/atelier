# Capture in Atelier Pilot

The first two desktop targets are one Figma frame and one Slack message. Double Option arms selection. A click identifies the item, Escape cancels. Show a source preview traveling to the top center and settle into a confirmation after durable capture. Preserve error feedback, reduced motion, and the active application.

## Data paths

- Browser extension → existing authenticated Workers API → Supabase save and asset rows plus private storage. Pilot reads through the account's Supabase session and row policies, imports by stable save ID and uses the main canvas placement logic. The browser can save while Pilot is closed.
- Desktop → Swift selection and preview → Rust queue → get_pending_capture → saveDesktopCapture → IndexedDB → finish_capture. New references enter the normal board placement and desktop_library sync. Native acknowledgment follows local persistence. Supabase availability controls cloud sync independently.
- One listener per session. Stop on sign-out. Preserve source links and text when available. Do not capture unrelated apps or publish private fixtures.

## Acceptance

Verify keyboard tap and cancellation logic, targeting, animation and errors, session isolation, save replay, placement, recovery after restart, and the actual signed Pilot bundle. Test against generated content. Distinguish fixture coverage from real app and permission checks.

## Verification on the signed local build

The local renderer pilot-CqFoR_my.js passed the persistent WebKit test using simulated Slack IPC and a temporary Supabase account with a private hosted PNG. The two items stayed unique after reload. Cleanup completed. TypeScript and all 364 renderer tests passed. The extension agent reported 76 passing tests and fixture checks for capture, motion, retry, cancellation and reduced motion. The unpacked directory matched the production build.

All four Rust capture queue tests passed, including account separation and recovery. The ad-hoc signed app passed codesign verification, --capture-helper --self-test and --preview-test. The launched app spawned the capture helper. Independent contract review by cd5ea711 found no blocking defects. openLibrary awaits refsReady. Very long Unicode text can hit Rust's character limit before Swift's truncation limit.

Live-target verification remains open. No private Figma or Slack item was captured. Chrome needs an extension reload and optional screenshot access. The first sync also imports hosted web uploads. The full acceptance gate remains open until the live checks pass.

## Updated release

Rebuilt after the final Swift and Rust changes. Verified the embedded pilot-KkAAPUM9.js, local networking entitlement in Info.plist, ad-hoc signature, native self-test and synthetic preview. Repeated the four capture queue tests and isolated WebKit/Supabase check successfully. Relaunched the bundle and confirmed the helper started. Live targets remain unverified.
