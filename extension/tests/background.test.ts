import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";

const { startCapture } = vi.hoisted(() => ({ startCapture: vi.fn() }));
vi.mock("../utils/pipeline", () => ({ startCapture, retryCapture: vi.fn() }));
import { runTool } from "../entrypoints/background";

beforeEach(() => {
  fakeBrowser.reset();
  startCapture.mockReset();
  startCapture.mockResolvedValue(null);
});

describe("toolbar capture", () => {
  it("saves text selected in an accessible child frame", async () => {
    const execute = vi.spyOn(fakeBrowser.scripting, "executeScript").mockResolvedValue([
      { frameId: 0, result: { text: "", focused: false } },
      { frameId: 2, result: { text: "Stale selection", focused: false } },
      { frameId: 3, result: { text: "Selected in a frame", focused: true } },
    ] as never);
    await runTool({ id: 1, windowId: 1, url: "https://example.com", title: "Example" } as never, "page");
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 1, allFrames: true } }));
    expect(startCapture).toHaveBeenCalledWith(expect.objectContaining({ request: { kind: "text", text: "Selected in a frame" } }), expect.anything(), expect.any(Function), expect.anything());
    execute.mockRestore();
  });

  it("does not capture an inactive selection when focus cannot be identified", async () => {
    const execute = vi.spyOn(fakeBrowser.scripting, "executeScript").mockResolvedValue([
      { frameId: 0, result: { text: "", focused: false } },
      { frameId: 2, result: { text: "Stale selection", focused: false } },
    ] as never);
    await runTool({ id: 1, windowId: 1, url: "https://example.com", title: "Example" } as never, "page");
    expect(startCapture).not.toHaveBeenCalled();
    execute.mockRestore();
  });
});
