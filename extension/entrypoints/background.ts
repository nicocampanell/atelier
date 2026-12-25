// Adapted from Pond (MIT) apps/extension/entrypoints/background/{index,menus,toolbar,overlay}.ts @ deb305e
import { browser, type Browser } from "wxt/browser";
import type { CaptureMessage, CaptureState, CaptureStateMessage } from "../lib/contracts";
import { SETTINGS_KEY } from "../lib/contracts";
import { retryCapture, startCapture, type CaptureContext } from "../utils/pipeline";
import { getSettings } from "../utils/settings";
import type { BackgroundMessage, OverlayCommand, PickMessage, PreviewMessage } from "../utils/messages";
import { captureTab, cropToSelection, thumbnail, type CropRect } from "../utils/screenshot";

const OVERLAY_SCRIPT = "/content-scripts/overlay.js";
const MENU_PAGE = "atelier-save-page";
const MENU_TEXT = "atelier-save-text";
const MENU_IMAGE = "atelier-save-image";
const MENU_VIDEO = "atelier-save-video";
const MENU_REGION = "atelier-save-region";
const MENU_SETTINGS = "atelier-settings";

function isWebUrl(url: string | undefined): url is string {
  return !!url && /^https?:\/\//i.test(url);
}

// ---------------------------------------------------------------- overlay delivery

async function sendToTab(tabId: number, message: unknown): Promise<boolean> {
  try {
    await browser.tabs.sendMessage(tabId, message);
    return true;
  } catch {
    return false;
  }
}

/** Injecting twice would stack overlays, so only inject when nothing answered. False on pages that refuse scripts. */
async function deliver(tabId: number, message: unknown): Promise<boolean> {
  if (await sendToTab(tabId, message)) return true;
  try {
    await browser.scripting.executeScript({ target: { tabId }, files: [OVERLAY_SCRIPT] });
  } catch {
    return false;
  }
  return sendToTab(tabId, message);
}

const BADGES: Partial<Record<CaptureState["state"], { text: string; color: string }>> = {
  saved: { text: "✓", color: "#1f9d55" },
  ready: { text: "✓", color: "#1f9d55" },
  duplicate: { text: "✓", color: "#1f9d55" },
  failed: { text: "!", color: "#cc3333" },
  "signed-out": { text: "!", color: "#dd9b00" },
};

function flashBadge(tabId: number | undefined, state: CaptureState) {
  const badge = BADGES[state.state];
  if (!badge || !browser.action) return;
  const target = tabId === undefined ? {} : { tabId };
  void browser.action.setBadgeBackgroundColor({ color: badge.color, ...target }).catch(() => {});
  void browser.action.setBadgeText({ text: badge.text, ...target }).catch(() => {});
  setTimeout(() => void browser.action.setBadgeText({ text: "", ...target }).catch(() => {}), 2500);
}

/** One chain per tab keeps states in order and stops two emits from both injecting the overlay. */
const chains = new Map<number, Promise<void>>();

function queue(tabId: number, message: CaptureStateMessage | PreviewMessage, onMissed?: () => void) {
  const next = (chains.get(tabId) ?? Promise.resolve())
    .then(() => deliver(tabId, message))
    .then((shown) => {
      if (!shown) onMissed?.();
    })
    .catch(() => {});
  chains.set(tabId, next);
}

function emit(update: CaptureState, ctx: CaptureContext) {
  const tabId = ctx.tabId;
  if (tabId === undefined) return flashBadge(undefined, update);
  queue(tabId, { type: "atelier.capture-state", update }, () => flashBadge(tabId, update));
}

function preview(ctx: CaptureContext, message: Omit<PreviewMessage, "type">) {
  if (ctx.tabId !== undefined) queue(ctx.tabId, { type: "atelier.preview", ...message });
}

// ---------------------------------------------------------------- capture entry points

type Look = { blob?: Blob; image?: string; from?: PreviewMessage["from"] };

async function capture(msg: CaptureMessage, ctx: CaptureContext, look: Look = {}) {
  const request = msg.request;
  const started = await startCapture(msg, ctx, emit, {
    blob: look.blob,
    // Covers images the page doesn't show at this URL (e.g. a site hook's full-size original).
    onBlob: (captureId, blob) => void thumbnail(blob).then((image) => image && preview(ctx, { captureId, image })),
  });
  if (!started) return null;
  const { captureId } = started.reply;
  if (started.reply.state === "sending") {
    if (look.image) preview(ctx, { captureId, image: look.image, from: look.from });
    else if (request.kind === "image") preview(ctx, { captureId, mediaUrl: request.imageUrl });
    else if (request.kind === "video") preview(ctx, { captureId, mediaUrl: request.videoUrl });
    else if (request.kind === "text") preview(ctx, { captureId, text: request.text.trim().slice(0, 160) });
  }
  // The first state is shown right away; later ones arrive through emit().
  emit(started.reply, ctx);
  void started.done.catch(() => {});
  return started;
}

export type Tool = "page" | "region";

export async function runTool(tab: Browser.tabs.Tab, tool: Tool): Promise<void> {
  if (tab.id === undefined) return;
  if (!isWebUrl(tab.url)) {
    flashBadge(tab.id, { state: "failed", captureId: "", message: "", retry: false });
    return;
  }
  if (tool === "page") {
    let selected = "";
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => {
          const active = document.activeElement;
          const focused = document.hasFocus();
          if (active instanceof HTMLIFrameElement || active instanceof HTMLFrameElement) return { text: "", focused: false };
          if (active instanceof HTMLInputElement && active.type === "password") return { text: "", focused };
          if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
            return { text: active.value.slice(active.selectionStart ?? 0, active.selectionEnd ?? 0), focused };
          }
          return { text: window.getSelection()?.toString() ?? "", focused };
        },
      });
      const focused = results.find(({ result }) => result?.focused)?.result;
      if (!focused && results.some(({ result }) => result?.text.trim())) {
        emit({ state: "failed", captureId: crypto.randomUUID(), message: "Couldn't identify the selected text. Right-click it and choose Save selected text to Atelier.", retry: false }, { tabId: tab.id, windowId: tab.windowId });
        return;
      }
      selected = focused?.text ?? "";
    } catch {
      // Pages that disallow script injection can still be saved as links.
    }
    await capture(
      { type: "atelier.capture", request: selected.trim() ? { kind: "text", text: selected } : { kind: "page", url: tab.url, title: tab.title }, origin: { type: "toolbar" } },
      { tabId: tab.id, windowId: tab.windowId },
    );
    return;
  }
  await deliver(tab.id, { type: "atelier.overlay", view: "region" } satisfies OverlayCommand);
}

async function onCommand(command: string) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (command === "save-page") {
    if (!isWebUrl(tab.url) || tab.id === undefined) return;
    await capture(
      { type: "atelier.capture", request: { kind: "page", url: tab.url, title: tab.title }, origin: { type: "shortcut" } },
      { tabId: tab.id, windowId: tab.windowId },
    );
  } else if (command === "screenshot-region") {
    await runTool(tab, "region");
  }
}

export async function handleMenuClick(info: Browser.contextMenus.OnClickData, tab?: Browser.tabs.Tab) {
  const id = String(info.menuItemId);
  if (id === MENU_SETTINGS) return openPopup();
  if (!tab || tab.id === undefined) return;
  const ctx = { tabId: tab.id, windowId: tab.windowId };
  const pageUrl = info.pageUrl ?? tab.url;
  if (id === MENU_TEXT && info.selectionText?.trim()) {
    await capture({ type: "atelier.capture", request: { kind: "text", text: info.selectionText }, origin: { type: "menu" } }, ctx);
    return;
  }
  if (id === MENU_PAGE && isWebUrl(tab.url)) {
    await capture({ type: "atelier.capture", request: { kind: "page", url: tab.url, title: tab.title }, origin: { type: "menu" } }, ctx);
    return;
  }
  if (id === MENU_REGION) return void (await runTool(tab, "region"));
  if (id === MENU_VIDEO && isWebUrl(pageUrl)) {
    const videoUrl = info.srcUrl ?? "";
    if (isWebUrl(videoUrl)) {
      const media = new URL(videoUrl);
      // activeTab covers the tab's origin. Request a CDN origin only on this explicit menu click.
      if (media.origin !== new URL(tab.url ?? pageUrl).origin) {
        await browser.permissions.request({ origins: [`${media.origin}/*`] }).catch(() => false);
      }
    }
    await capture(
      { type: "atelier.capture", request: { kind: "video", videoUrl, pageUrl, title: tab.title }, origin: { type: "menu" } },
      ctx,
    );
    return;
  }
  if (id === MENU_IMAGE && info.srcUrl && isWebUrl(info.srcUrl) && isWebUrl(pageUrl)) {
    await capture(
      { type: "atelier.capture", request: { kind: "image", imageUrl: info.srcUrl, pageUrl, title: tab.title }, origin: { type: "menu" } },
      ctx,
    );
  }
}

async function openPopup() {
  try {
    await browser.action.openPopup();
  } catch {
    await browser.tabs.create({ url: browser.runtime.getURL("/popup.html") });
  }
}

function createMenus() {
  void browser.contextMenus.removeAll().then(() => {
    browser.contextMenus.create({ id: MENU_PAGE, title: "Save page to Atelier", contexts: ["page", "selection"] });
    browser.contextMenus.create({ id: MENU_TEXT, title: "Save selected text to Atelier", contexts: ["selection"] });
    browser.contextMenus.create({ id: MENU_IMAGE, title: "Save image to Atelier", contexts: ["image"] });
    browser.contextMenus.create({ id: MENU_VIDEO, title: "Save video to Atelier", contexts: ["video"] });
    browser.contextMenus.create({ id: MENU_REGION, title: "Save region to Atelier", contexts: ["page", "selection", "image"] });
    browser.contextMenus.create({ id: MENU_SETTINGS, title: "Choose project…", contexts: ["action"] });
  });
}

/** Signed out: the toolbar opens the popup (sign-in). Signed in: one click saves the page. */
async function applyToolbar() {
  if (!browser.action) return;
  const { accessToken } = await getSettings();
  await browser.action.setPopup({ popup: accessToken ? "" : "popup.html" }).catch(() => {});
  await browser.action.setTitle({ title: accessToken ? "Save to Atelier" : "Sign in to Atelier" }).catch(() => {});
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => createMenus());
  browser.runtime.onStartup.addListener(() => createMenus());
  void applyToolbar();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[SETTINGS_KEY]) void applyToolbar();
  });

  browser.action?.onClicked.addListener((tab) => void runTool(tab, "page"));
  browser.commands.onCommand.addListener((c) => void onCommand(c));
  browser.contextMenus.onClicked.addListener((info, tab) => void handleMenuClick(info, tab));

  browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return false;
    const message = raw as CaptureMessage | BackgroundMessage;
    const tabId = sender.tab?.id;
    if (message?.type === "atelier.capture") {
      void capture(message, { tabId, windowId: sender.tab?.windowId }).then((s) => sendResponse(s?.reply ?? null));
      return true;
    }
    if (message?.type === "atelier.retry") {
      void retryCapture(message.captureId, emit);
      return false;
    }
    if (message?.type === "atelier.open-app") {
      void getSettings().then((s) => browser.tabs.create({ url: s.serverUrl }));
      return false;
    }
    if (message?.type === "atelier.pick") {
      void onPick(message, sender.tab);
      return false;
    }
    if (message?.type === "atelier.region-result") {
      void onRegionResult(message, sender.tab);
      return false;
    }
    return false;
  });

  if (typeof __ATELIER_TEST__ !== "undefined" && __ATELIER_TEST__) {
    // Test hook: lets the E2E script drive the same functions the UI drives.
    (globalThis as Record<string, unknown>).__atelierTest = { runTool, handleMenuClick, onCommand };
  }
});

async function onRegionResult(message: Extract<BackgroundMessage, { type: "atelier.region-result" }>, tab?: Browser.tabs.Tab) {
  if (!tab || tab.id === undefined || !message.rect || !isWebUrl(tab.url)) return;
  await saveShot(tab, { pageUrl: tab.url, title: tab.title, rect: message.rect }, { type: "menu" });
}

const SHOT_PERMISSION = "Turn on “Double-Option capture” in the Atelier popup, then try again.";

/** Takes the screenshot before any of Atelier's UI returns, so the preview shows exactly the saved pixels. */
async function saveShot(
  tab: Browser.tabs.Tab,
  shot: { pageUrl: string; title?: string; rect: CropRect },
  origin: CaptureMessage["origin"],
) {
  const ctx = { tabId: tab.id, windowId: tab.windowId };
  const { rect } = shot;
  const msg: CaptureMessage = { type: "atelier.capture", request: { kind: "screenshot", ...shot }, origin };
  if (!(await getSettings()).accessToken) return void (await capture(msg, ctx));
  const blob = await takeShot(tab, rect);
  if (!blob) return;
  const image = (await thumbnail(blob)) ?? undefined;
  await capture(msg, ctx, { blob, image, from: { x: rect.x, y: rect.y, w: rect.w, h: rect.h } });
}

/** Clears Atelier's own UI first so it is not in the pixels. Null after showing why it couldn't capture. */
async function takeShot(tab: Browser.tabs.Tab, rect?: CropRect): Promise<Blob | null> {
  const tabId = tab.id!;
  await chains.get(tabId);
  await sendToTab(tabId, { type: "atelier.overlay", view: "clear" } satisfies OverlayCommand);
  await new Promise((r) => setTimeout(r, 120));
  try {
    return await captureTab(tabId, tab.windowId, rect);
  } catch (e) {
    const raw = e instanceof Error ? e.message : "";
    const message = /activeTab|all_urls/i.test(raw) ? SHOT_PERMISSION : raw || "Couldn't capture this tab.";
    emit({ state: "failed", captureId: crypto.randomUUID(), message, retry: false }, { tabId, windowId: tab.windowId });
    return null;
  }
}

const PICK_HOSTS = { figma: /(^|\.)figma\.com$/, slack: /^app\.slack\.com$/ };

async function onPick(message: PickMessage, tab?: Browser.tabs.Tab) {
  if (!tab || tab.id === undefined || !isWebUrl(tab.url) || !PICK_HOSTS[message.site]?.test(new URL(tab.url).hostname)) return;
  if (message.site === "slack") {
    const pageUrl = isWebUrl(message.url) ? message.url : tab.url;
    return saveShot(tab, { pageUrl, title: message.title.slice(0, 200), rect: message.rect }, { type: "shortcut" });
  }
  const ctx = { tabId: tab.id, windowId: tab.windowId };
  // tab.url carries the selected layer's node-id, so the save links back to it.
  const msg: CaptureMessage = { type: "atelier.capture", request: { kind: "screenshot", pageUrl: tab.url, title: tab.title }, origin: { type: "shortcut" } };
  if (!(await getSettings()).accessToken) return void (await capture(msg, ctx));
  const full = await takeShot(tab);
  if (!full) return;
  const found = await cropToSelection(full, message.point, message.dpr).catch(() => null);
  if (!found) {
    await deliver(tab.id, { type: "atelier.overlay", view: "region", hint: "Couldn't find the frame. Drag around it, or Esc to cancel." } satisfies OverlayCommand);
    return;
  }
  const image = (await thumbnail(found.blob)) ?? undefined;
  await capture(msg, ctx, { blob: found.blob, image, from: found.from });
}
