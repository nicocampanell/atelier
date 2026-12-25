// Extension-internal messages beyond the contract's CaptureMessage / CaptureStateMessage.
// None of these ever carries the token.
export interface CssRect { x: number; y: number; w: number; h: number }
export type OverlayCommand = { type: "atelier.overlay"; view: "region" | "clear" | "ping"; hint?: string };
export interface RegionResult {
  type: "atelier.region-result";
  rect: { x: number; y: number; w: number; h: number; dpr: number } | null;
}
export interface RetryMessage {
  type: "atelier.retry";
  captureId: string;
}
export interface OpenAppMessage {
  type: "atelier.open-app";
}
/** Picker (Figma / Slack pages) → background, after double Option then a click. */
export type PickMessage =
  | { type: "atelier.pick"; site: "slack"; rect: CssRect & { dpr: number }; url: string; title: string }
  | { type: "atelier.pick"; site: "figma"; point: { x: number; y: number }; dpr: number };
export type BackgroundMessage = RegionResult | RetryMessage | OpenAppMessage | PickMessage;
/** Background → overlay: what the save looks like. Arrives before or during the capture's states. */
export interface PreviewMessage {
  type: "atelier.preview";
  captureId: string;
  /** JPEG data URL of the captured pixels. */
  image?: string;
  /** An image or video URL to look for on the page. */
  mediaUrl?: string;
  /** Selected text being saved. */
  text?: string;
  /** Where on screen the item is (CSS pixels); the thumbnail travels from here. */
  from?: CssRect;
}
