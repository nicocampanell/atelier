# Atelier for Mac · local pilot

Open `/Applications/Atelier.app` on the development Mac. The local package is signed with a self-signed local identity ("Atelier Local Signing", created by `desktop/setup-signing.sh`) and has no Developer ID or notarization. It opens an independent library. It neither imports browser data nor connects to the hosted account, Chrome extension or MCP.

Choose **Atelier → Set Up Local Search** to verify the pinned full 740M EmbeddingGemma 2 files and download any missing ones. Inference runs locally. Existing cached weights work offline. Saving and keyword matching do not require the model.

## Quick capture

Double-tap **Option** within 550 ms. The shortcut works across apps with Input Monitoring enabled, and while Atelier is focused otherwise. A border and **Select element** prompt appear. Click a supported element, drag to capture a region, or press **Escape** to cancel. Ordinary Option shortcuts and Option-drags stay available.

Check **Capture → Capture Access…** for the listener and the permissions reported by the running helper. Use **Enable Selection Capture…** to request Input Monitoring for double Option in other apps and Accessibility for identifying clicked items. Click a card or drag a region inside the focused Atelier canvas without granting Accessibility or Screen Recording. External element lookup runs in the main app. Use **Enable Screen Recording…** for screenshots of other apps. Return to Atelier after changing permissions, or quit and reopen it if macOS asks. If an older copy has a grant, make sure the app listed in Privacy & Security is the installed copy at `/Applications/Atelier.app`. Rebuilds signed with the same local identity keep their grants because the designated requirement is the identifier plus certificate, not a build hash. Ad hoc builds (`ATELIER_SIGN_IDENTITY=-`) need new grants after every rebuild.

The app writes the last listener state, shortcut registration, permission flags, process ID and failure code to `capture-status.json` inside its user data folder. Check that the process ID matches the running app. No captured content is included.

- **Capture → Select Element** or **Option + Shift + E** opens the selector even when the global Option listener is unavailable. **Option + Shift + R** opens the macOS screenshot picker.
- In Figma desktop, enable the desktop MCP server in Dev Mode. Double-tap **Option**, then click a frame on the Figma canvas. Figma exports the selection as a PNG, and Atelier saves it and shows the preview at the top of the capture display. Use **Option + Shift + E** for the regular picker or **Option + Shift + R** to capture a region.
- Selection capture in other apps depends on what the source app exposes. For unsupported content, use region capture or copy it and choose **Capture → Capture Clipboard**.
- Supported web images save visible pixels and an available source link. Local non-image files and folders (including package documents) stay in place and save as links. Screenshots over 25 MB are refused with a prompt to select a smaller region. Error cards close on their own after about 12 seconds and never hold back later Saved cards. Moving them can break the saved reference. The card appears at the top of the capture display after the library saves the item. Add a thought with **Command + Return** or click **Skip**. Closing the card leaves the original saved. Use **Capture → Add a Thought** to focus an open card. Failed imports can be replayed with **Capture → Retry Pending Captures**.

Press **Command K** to search for the thought. Media processing runs separately and can take a while. Videos use up to six frames from the first 30 seconds. The sampler also tries to decode audio on short clips. There is no standalone audio importer.

## Development

From the checkout root with the existing web dependencies available, run `npm --prefix desktop ci`, `npm --prefix desktop/ai ci`, `npm --prefix web run build:desktop`, then `npm --prefix desktop start`. Use an empty absolute ATELIER_PROFILE directory for isolated development. Build the native helper with `desktop/native/build.sh` (requires Swift on macOS). Run `desktop/setup-signing.sh` once to create the signing identity (it does nothing if it exists), then `npm --prefix desktop run package` to regenerate the arm64 app. Packaging fails if the identity is missing; set ATELIER_SIGN_IDENTITY to use another identity, or `-` for ad hoc. Packaging replaces only the build output. The renderer, Electron shell and AI package have separate build inputs. Repackage after any runtime change.

The persistent Electron profile owns the IndexedDB originals and browser board store. The pending-captures folder protects staged images until the renderer acknowledges them. The search.sqlite database is derived data. Never clear the profile to reset search. A quit between saving a reference and board persistence can leave the reference in the library without a placement. Retain browser originals and backups.

## Checks

Run `npm --prefix desktop test`, `npm --prefix desktop/ai test`, and `VITE_API_URL='' npm --prefix web test -- --maxWorkers=2`. With weights provisioned, run `node desktop/ai/smoke.mjs --offline`. With Playwright available on NODE_PATH, `node desktop/smoke.cjs` exercises the packaged app using an isolated temporary profile and generated PNG, text, file and link fixtures. It verifies the original hash, note, placement and visual lookup across a quit. It never takes a live screenshot.

For the native check, use a non-sensitive test window and a clean Mac profile. Verify the menu and shortcut, cancel with Escape, deny access and retry after granting Screen Recording permission. Confirm exactly one reference per successful selection. Check dismissal, relaunch and a skipped note. Do not mark permission behavior verified from the staged PNG test.
