import assert from "node:assert/strict";
import test from "node:test";
import { getRoot, isReady, normalizeBlock, readResource } from "../src/extractor.js";
import { childrenOf, inlinePiece, mediaOf, reference } from "../src/model.js";

test("normalizes JSON-safe nested blocks with stable IDs and removes unrelated properties", () => {
  const image = { id: "cover", type: "image", snapshot: { image: { token: "opaque", name: "cover.png",
    url: "https://a.feishu.cn/image.png", secret: "ignored" } } };
  const synced = { type: "text", zoneState: { content: { ops: [{ insert: "hello", attributes: { bold: true, secret: true } }] } } };
  const root = { type: "page", children: [image], innerBlockManager: { rootBlockModel: { children: [image, synced] } } };
  const normalized = normalizeBlock(root);
  assert.equal(childrenOf(normalized).length, 2);
  assert.equal(normalized.children[0].snapshot.image.url, "https://a.feishu.cn/image.png");
  assert.equal(normalized.children[1].id, "root-1");
  assert.equal(normalized.children[1].zone_state.content.ops[0].attributes.bold, true);
  assert.doesNotMatch(JSON.stringify(normalized), /secret|ignored/);
});

test("checks nested pending blocks and missing root", () => {
  assert.throws(() => getRoot({}), /文档模型/);
  assert.equal(isReady({ children: [{ type: "column", children: [{ snapshot: { type: "pending" } }] }] }), false);
  assert.equal(isReady({ children: [{ type: "image", snapshot: {} }] }), false);
  assert.equal(isReady({ children: [{ type: "synced_reference", children: [], synced_children: [{ type: "text" }] }] }), true);
});

test("normalizes inline links, mention objects, file metadata and token references", () => {
  const base = "https://team.feishu.cn/wiki/abc";
  for (const link of [base, { url: base }, { link: base }]) assert.equal(inlinePiece({ attributes: { link } }).link, base);
  assert.equal(inlinePiece({ attributes: { link: "javascript:alert(1)" } }).link, "");
  assert.equal(reference("sheet", { sheet: { token: "sheetId" } }, base).url, "https://team.feishu.cn/sheets/sheetId");
  const op = inlinePiece({ insert: { mention_doc: { title: "说明", url: base } } });
  assert.equal(op.text, "@说明");
  assert.equal(op.link, base);
  const file = normalizeBlock({ id: "m", type: "file", snapshot: { file: {
    file_name: "movie", file_token: "t", size: 128, mime_type: "video/mp4", download_url: base,
  } } });
  const movie = mediaOf(file);
  assert.deepEqual([movie.kind, movie.name, movie.token, movie.size, movie.mime, movie.url], ["video", "movie", "t", 128, "video/mp4", base]);
});

test("bounded credential fetch rejects forbidden, streaming, oversized, empty and login responses", async (t) => {
  const cases = [
    [new Response(null, { status: 403 }), "403_forbidden"],
    [new Response("body", { headers: { "content-type": "application/vnd.apple.mpegurl" } }), "stream_only"],
    [new Response("a", { headers: { "content-length": "5" } }), "too_large"],
    [new Response("oversized"), "too_large"], [new Response(""), "expired_or_empty"],
    [new Response("<p>", { headers: { "content-type": "text/html" } }), "expired_or_empty"],
  ];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.credentials, "include");
    return cases[0][0];
  });
  while (cases.length) {
    await assert.rejects(readResource("https://a.feishu.cn/file", 4, "file"), new RegExp(cases[0][1]));
    cases.shift();
  }
});

test("block-scoped DOM resolves a native video and respects nodownload", () => {
  const previous = { CSS: globalThis.CSS, document: globalThis.document, location: globalThis.location };
  try {
    let locked = false;
    globalThis.CSS = { escape: String };
    globalThis.location = new URL("https://team.feishu.cn/wiki/start");
    globalThis.document = { querySelector: () => ({
      querySelector: (selector) => selector.includes("nodownload") ? locked : { currentSrc: "https://team.feishu.cn/movie.mp4" },
    }) };
    const get = () => mediaOf(normalizeBlock({ id: "dom", type: "embed" }));
    assert.equal(get().kind, "video");
    assert.equal(get().url, "https://team.feishu.cn/movie.mp4");
    assert.equal(get().blocked, false);
    locked = true;
    assert.equal(get().blocked, true);
  } finally {
    Object.assign(globalThis, previous);
  }
});
