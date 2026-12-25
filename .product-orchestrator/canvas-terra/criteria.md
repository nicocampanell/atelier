# Canvas docking + text rework: match the reference clips
Repo: /Users/nicocampanell/Documents/altelier (branch tauri-pilot, LOTS OF UNCOMMITTED WORK - never git checkout/restore/stash/reset/commit; backup in /tmp/altelier-backup).
Frontend: web/. Checks: `cd web && npx tsc -b --noEmit false` as package.json does (`tsc -b`), `npx vitest run <files>`, `npx oxlint`. No new dependencies. Do not run a production build. Do not touch ports 5174/3000.
Reference evidence (look at these with Read): /tmp/altelier-ref/f/{a_text,a_group,a_settle,b_text,b_shrink,b_grow,b_grow2,b_multi}.jpg, a_tick.png; full sheets a/s01-02.jpg, b/s01-09.jpg. The user's recording of the CURRENT BAD behaviour: user/s01-04.jpg.
Everything visual is in CSS px; "screen px" = world px * zoom.

## A. Drag
1. Tile follows the pointer 1:1. No edge alignment to random lines, no gooey, no blue outline, no resizing DURING drag.
2. Dock candidate: a dragged member's edge facing an opposing edge of a stationary tile (right->left, bottom->top...). Range, signed distance between card edges in screen px: from +36 (apart) to -60 (overlapping, but never past 45% of either tile's depth). Must share perpendicular overlap >= 30% of the smaller span. Best = smallest |distance - gap|, with hysteresis so it does not flicker (current target is kept unless another beats it by 8px).
3. Magnet: only on the docking axis, only within 10 screen px of the exact gap position; held until 16 px. The other axis stays completely free, so the tile slides along the edge.
4. Amber tick (#FF9F0A-like, 3 screen px thick, round caps) crosses the gap perpendicular to the shared edge at the midpoint of the shared span. Runs from 10 screen px inside the target's edge to 10 screen px past the dragged edge (when overlapping, it covers the overlap plus 10 each side). Grows from the target edge: length scales 0->1 as distance goes 36->~14px. Slides along with the tile. Drawn above cards. Fades out in ~80ms on release. No other guide lines.
5. Group outlines are hidden while dragging (fade ~120ms).
## B. Release on a candidate -> dock
1. Gap between docked cards is DOCK_GAP = 6 world px (not 28).
2. Image/note/link/board cards: aspect kept, scaled so the shared side equals the target's: stacked (top/bottom) -> same width, x aligned; side by side -> same height, y aligned. Scale clamp 0.3..3.5 and min side 40; if clamped out, dock without resizing, aligned to nearest edge/centre.
3. Free text: NEVER scales its font. Stacked -> takes the target's width, rewraps, height follows the content. Side by side -> keeps size, aligns to nearest of top/centre/bottom if within 24px, else y unchanged.
4. Multi-selection: the member that faces the target is the one fitted; the entire selection scales by the same factor about it, inner gaps between docked members stay constant, text members keep font size and rewrap to their scaled width.
5. If the fit would overlap a non-dragged tile that is not the target (more than already before), dock without resizing; if still overlapping, only then keep free position. Ink drawings (`ref.ink`) neither dock nor are targets. Folder drop still wins over docking.
6. Settle animation: ~260ms, critically damped / ease-out (no bounce), from the released rect to the final rect (position AND size). Data (store) is written once with the FINAL boxes; animation is purely visual (e.g. WAAPI/FLIP on the block, font size of text must not visibly stretch - animate translate + width for text). Selection frame, brackets and group outline jump to the final place immediately, as in a_settle.jpg at 3.467s. In a multi-selection later members lag ~30ms. prefers-reduced-motion: no animation. A new pointerdown during settle must work from the final data with no jump/glitch.
7. Escape/cancel during drag: tile goes back to its original position.
## C. Group outline
1. Connected = cards facing with a gap <= 29.5 world px (old boards used 28) or overlapping cards, sharing >= 20% / 12px. Text participates. Ink does not. Zoom independent.
2. Outline = exact union of each card rect grown by 14px, small gaps/slivers closed, traced as a real SVG path with rounded corners r=24 convex and concave (radius limited to half the adjoining segment), including inner holes (see user's photo /private/tmp/claude-501/-Users-nicocampanell-Documents-altelier/02478f82-ce06-4a02-8b24-168dbf406f52/images/1.png). 1px non-scaling stroke, neutral grey (~rgba(20,18,14,.16) light, rgba(255,255,255,.16) dark), no fill, no blur filter. No liquid-gooey in this path.
3. Visible while the pointer is over any tile of a group, or for the group just docked; fades out (~300ms) when the pointer is on empty canvas, dragging, or marquee. On `(hover: none)` devices always visible except while dragging.
4. Ungrouped tiles have NO resting frame border.
## D. Selection chrome
1. Four thick round-capped corner arcs in neutral grey (~rgba(60,60,67,.6); dark: rgba(235,235,245,.6)), stroke 3 screen px, concentric with the card corner, sitting 7px outside the card. Constant size on screen, clamped for tiny tiles so arcs never touch (short boxes: like the "Tree of Ideas" box, brackets meet with a small gap at mid height). Hover (not selected): same arcs, thinner/lighter (~35% opacity). Arcs stay during drag. Multi-selection: one set of arcs around the whole selection, each selected text gets its thin hairline box.
2. No blue accent border/outline anywhere on tiles or text. Text selected: thin 1px neutral rounded (r~10) hairline box + arcs.  Keyboard :focus-visible still needs a visible ring.
3. Toolbar never covers the selected tile; hidden during drag and fades in after settle.
## E. Text boxes
Bugs seen in the user's clip: box height is fixed so text spills out below the box; S/M/L change the font but not the box; corner drag scales the font.
1. Box height ALWAYS equals the wrapped content (+ inner padding 10px x 12px). Font size is a property of the item, independent of width. Existing items keep the look they have now (current formula preset * item.w / ref.w is the migration default).
2. Corner drag on text changes WIDTH only and rewraps live; dragged side follows the pointer, opposite side fixed; the top edge stays fixed for bottom corners, bottom edge stays fixed for top corners; min width = longest word (cap 48). No font scaling.
3. S/M/L sets the font size to 16/24/36 and re-fits height. New empty text hugs its content while typing (grows horizontally up to 320px, then wraps) unless it has been given a width.
4. Editing uses identical font, size, padding, wrapping as display: no jump entering/leaving. Double-click (or Enter/click on the already selected text) edits; Escape/blur commits; empty text removed on commit.  Single click selects, drag moves from anywhere on the box, including hover hit area. Text cursor inside the editor only.
5. Survives reload, duplicate, server round trip (do not lose fontSize when mapping server items; merge from the local item).
Round 2 also covers easing, caption alignment, toolbar clearance and lost pointer rollback.
