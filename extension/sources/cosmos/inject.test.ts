// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEmitted } from "../_lib/emit";
import { resetInterceptors } from "../_lib/intercept";
import { inject } from "./inject";

const API = "https://api.cosmos.so/graphql";
let reply: unknown = {};
let posted: { request: unknown; dedupeKey: string }[] = [];

async function call(operationName: string, variables: object, response: unknown, url = API) {
  reply = response;
  await window.fetch(url, { method: "POST", body: JSON.stringify({ operationName, variables }) });
  await new Promise((r) => setTimeout(r, 20));
}

const tiles = {
  data: {
    elements: [
      { id: 11, generatedCaption: { text: "Red chair" }, media: { __typename: "StaticImage", url: "https://cdn.cosmos.so/a" } },
      { id: 12, media: { __typename: "Video", url: "https://cdn.cosmos.so/b.mp4", thumbnail: { url: "https://cdn.cosmos.so/b.jpg" } } },
    ],
  },
};

beforeEach(() => {
  posted = [];
  document.body.innerHTML = "";
  vi.spyOn(window, "postMessage").mockImplementation((message) => void posted.push(message));
  window.fetch = vi.fn(async () => new Response(JSON.stringify(reply))) as typeof fetch;
  inject();
});

afterEach(() => {
  resetInterceptors();
  resetEmitted();
  vi.restoreAllMocks();
});

describe("cosmos hook", () => {
  it("saves the images of elements added to a cluster", async () => {
    await call("Feed", {}, tiles);
    expect(posted).toHaveLength(0);
    await call("AddElementsToCluster", { elementIds: [11, 12], clusterId: 5 }, { data: {} });
    expect(posted.map((m) => m.request)).toEqual([
      { kind: "image", imageUrl: "https://cdn.cosmos.so/a", pageUrl: "https://www.cosmos.so/e/11", title: "Red chair" },
      { kind: "image", imageUrl: "https://cdn.cosmos.so/b.jpg", pageUrl: "https://www.cosmos.so/e/12" },
    ]);
  });

  it("treats a connect as a save and a removal as nothing", async () => {
    await call("EditElementsConnectionsToClusters", { elementIds: [11], clusterIdsToConnect: [], clusterIdsToDisconnect: [5] }, { data: {} });
    expect(posted).toHaveLength(0);
    await call("EditElementsConnectionsToClusters", { elementIds: [11], clusterIdsToConnect: [5] }, { data: {} });
    expect(posted.map((m) => m.dedupeKey)).toEqual(["cosmos:element:11"]);
  });

  it("finds a server-rendered tile in the page, else saves the element page", async () => {
    document.body.innerHTML = '<a href="/e/7"><img src="https://cdn.cosmos.so/seven"></a>';
    await call("AddElementsToCluster", { elementIds: [7, 8] }, { data: {} });
    expect(posted.map((m) => m.request)).toEqual([
      { kind: "image", imageUrl: "https://cdn.cosmos.so/seven", pageUrl: "https://www.cosmos.so/e/7" },
      { kind: "page", url: "https://www.cosmos.so/e/8" },
    ]);
  });

  it("ignores failed saves and other hosts", async () => {
    await call("AddElementsToCluster", { elementIds: [11] }, { errors: [{ message: "no" }] });
    await call("AddElementsToCluster", { elementIds: [11] }, { data: {} }, "https://evil.example/graphql");
    expect(posted).toHaveLength(0);
  });
});
