// Browser Figma and Slack only (the Mac app covers their desktop apps): double Option, then click a frame or message.
import { browser } from "wxt/browser";
import { viewportRect } from "./overlay.content/geometry";
import type { PickMessage } from "../utils/messages";
import { createDoubleTap } from "../utils/tap";

const MESSAGE = '[data-qa="message_container"], .c-message_kit__background';
const ARMED_MS = 15_000;

export default defineContentScript({
  matches: ["https://figma.com/*", "https://www.figma.com/*", "https://app.slack.com/*"],
  // Before the page's own listeners, so an armed Slack click can't also follow a link.
  runAt: "document_start",
  main(ctx) {
    const site = location.hostname === "app.slack.com" ? "slack" : "figma";
    const tap = createDoubleTap();
    let ui: { host: HTMLElement; box: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;
    let down: { x: number; y: number } | null = null;
    /** Swallows the rest of a Slack click after the pick. */
    let swallow = false;

    const disarm = () => {
      if (!ui) return;
      clearTimeout(ui.timer);
      ui.host.remove();
      ui = null;
      down = null;
    };
    const arm = () => {
      if (site === "figma" && !/^\/(design|file|board|slides)\//.test(location.pathname)) return;
      const host = document.createElement("atelier-pick");
      const root = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = `
        div { position: fixed; z-index: 2147483647; pointer-events: none; }
        .hint { top: 16px; left: 50%; transform: translateX(-50%); padding: 8px 14px; border-radius: 999px; white-space: nowrap;
          font: 600 13px/1.4 -apple-system, BlinkMacSystemFont, sans-serif; color: #fff; background: rgba(24,24,28,.9); border: 1px solid rgba(255,255,255,.2); }
        .box { border: 2px solid #8ab4f8; border-radius: 6px; background: rgba(138,180,248,.12); display: none; }`;
      const hint = document.createElement("div");
      hint.className = "hint";
      hint.setAttribute("role", "status");
      hint.textContent = `Click a ${site === "figma" ? "frame" : "message"} to save. Esc to cancel.`;
      const box = document.createElement("div");
      box.className = "box";
      root.append(style, box, hint);
      document.documentElement.append(host);
      ui = { host, box, timer: setTimeout(disarm, ARMED_MS) };
    };

    const send = (message: PickMessage) => {
      disarm();
      const go = () => void browser.runtime.sendMessage(message).catch(() => {});
      // Figma paints its selection outline after the click; Slack only needs our highlight gone.
      if (message.site === "figma") setTimeout(go, 450);
      else requestAnimationFrame(() => requestAnimationFrame(go));
    };

    const onKey = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
      if (ui && e.key === "Escape" && e.type === "keydown") {
        e.preventDefault();
        e.stopImmediatePropagation();
        return disarm();
      }
      if (tap.key(e, performance.now())) ui ? disarm() : arm();
    };

    const onSlack = (e: MouseEvent, message: HTMLElement | null) => {
      if (swallow) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type === "click") swallow = false;
        return;
      }
      if (!ui) return;
      if (!message) return void (e.type === "pointerdown" && disarm());
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type !== "pointerdown" || e.button !== 0) return;
      swallow = true;
      const b = message.getBoundingClientRect();
      const rect = viewportRect({ x: b.x, y: b.y, width: b.width, height: b.height });
      if (!rect) return disarm();
      const part = (qa: string) => message.querySelector<HTMLElement>(`[data-qa="${qa}"]`)?.textContent?.trim();
      const link = message.querySelector<HTMLAnchorElement>("a.c-timestamp[href]")?.href;
      const title = [part("message_sender_name"), part("message-text") ?? message.textContent?.trim()].filter(Boolean).join(": ");
      send({ type: "atelier.pick", site: "slack", rect, url: link ?? location.href, title: `Slack: ${title}`.slice(0, 120) });
    };

    const onPointer = (e: MouseEvent) => {
      if (!e.isTrusted) return;
      if (e.type === "pointerdown") {
        tap.reset();
        swallow = false;
      }
      const target = e.target instanceof Element ? e.target : null;
      if (site === "slack") return onSlack(e, target?.closest<HTMLElement>(MESSAGE) ?? null);
      // Figma keeps the click: it is what selects the frame.
      if (!ui) return;
      if (e.type === "pointerdown") {
        if (e.button !== 0 || e.altKey || target?.closest('button, input, [role="button"], [role="menu"]')) return disarm();
        down = { x: e.clientX, y: e.clientY };
      } else if (e.type === "pointerup" && down) {
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
        if (moved) return disarm();
        send({ type: "atelier.pick", site: "figma", point: down, dpr: devicePixelRatio });
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!ui || site !== "slack") return;
      const b = (e.target instanceof Element ? e.target.closest(MESSAGE) : null)?.getBoundingClientRect();
      ui.box.style.cssText = b ? `display:block;left:${b.x}px;top:${b.y}px;width:${b.width - 4}px;height:${b.height - 4}px` : "";
    };
    const cancel = () => { tap.reset(); disarm(); };

    const options = { capture: true, signal: ctx.signal };
    for (const type of ["keydown", "keyup"] as const) window.addEventListener(type, onKey, options);
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click"] as const) window.addEventListener(type, onPointer, options);
    window.addEventListener("pointermove", onMove, options);
    window.addEventListener("wheel", () => { tap.reset(); if (ui) ui.box.style.display = "none"; }, { ...options, passive: true });
    window.addEventListener("blur", cancel, { signal: ctx.signal });
    ctx.onInvalidated(disarm);
  },
});
