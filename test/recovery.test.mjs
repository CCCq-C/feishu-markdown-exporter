import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { childrenOf } from "../src/model.js";
import { createSession, isReady, normalizeBlock, MAX_MODEL_BYTES } from "../src/extractor.js";
import { prepareAssets } from "../src/assets.js";
import { buildArchive } from "../src/archive.js";
import { renderWord } from "../src/word.js";
import { renderMarkdown } from "../src/markdown.js";
import { readChunks } from "../src/download.js";

const host = "https://team.feishu.cn/";
const doc = host + "docx/demo";
const text = (id, value) => ({ id, type: "text", zoneState: { allText: value } });
const file = (id, name, path, token) => ({ id, type: "file", snapshot: { file: { name, token, url: host + path } } });

function mount(t, children, fetch, onWait) {
  const root = { type: "page", zoneState: { allText: "test" }, children };
  const original = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  globalThis.document = { querySelector: () => null };
  globalThis.window = { PageMain: { blockManager: { rootBlockModel: root } } };
  globalThis.location = new URL(doc + "?sign=page-secret#old");
  t.mock.method(globalThis, "fetch", fetch || (() => assert.fail("unexpected request")));
  const timer = globalThis.setTimeout;
  if (onWait) t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 300) return timer(callback, delay, ...args);
    onWait();
    queueMicrotask(callback);
  });
  const session = createSession();
  t.after(() => {
    session.close();
    Object.assign(globalThis, original);
  });
  return session;
}

const pipeline = (session, format = "markdown") => ({
  format,
  open: (id, limit) => session.open(id, limit),
  read: (_, size) => readChunks(size, (offset) => session.chunk(offset)),
});
async function zipOf(blob) {
  return JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
}
async function word(model, assets) {
  const zip = await zipOf(await renderWord(model, assets));
  return (await zip.file("word/document.xml").async("text")) + (await zip.file("word/_rels/document.xml.rels").async("text"));
}

test("three child sources merge in order by ID or reference even with empty synced_children", async () => {
  const shared = text("A", "first");
  const byRef = text("", "blank");
  const inner = text("C", "third");
  const block = {
    type: "synced_reference",
    children: [shared, byRef],
    synced_children: [text("A", "duplicate"), byRef, text("B", "second")],
    innerBlockManager: { rootBlockModel: { children: [shared, text("B", "duplicate"), inner] } },
  };
  assert.deepEqual(childrenOf(block).map((node) => node.zoneState.allText), ["first", "blank", "second", "third"]);
  const root = normalizeBlock({ type: "page", children: [block,
    { type: "synced_reference", children: [], synced_children: [], innerBlockManager: { rootBlockModel: { children: [text("Z", "inner-only")] } } }] });
  for (const body of [renderMarkdown({ root }), await word({ root })]) {
    assert.match(body, /first[\s\S]*blank[\s\S]*second[\s\S]*third[\s\S]*inner-only/);
    assert.doesNotMatch(body, /duplicate/);
  }
});

test("pending snapshots and partially loaded synced parents keep waiting even when they have children", async (t) => {
  const pending = { ...text("P", ""), snapshot: { type: "pending" }, children: [text("C", "child")] };
  const synced = { type: "synced_reference", isAllDataReady: false, children: [pending] };
  let rounds = 0;
  const session = mount(t, [synced], null, () => {
    rounds++;
    if (rounds === 2) {
      pending.snapshot.type = "text";
      pending.zoneState.allText = "ready";
    }
    if (rounds === 4) synced.isAllDataReady = true;
  });
  assert.equal(isReady(pending), false);
  const model = await session.extract();
  assert.equal(rounds, 4);
  assert.equal(model.pendingCount, 0);
  assert.equal(renderMarkdown(model), "ready\n\nchild\n");
  assert.deepEqual((await prepareAssets(model, pipeline(session))).notices, []);
});

test("60 pending rounds preserve available body, emit Markdown and Word warnings and report exact count", async (t) => {
  let rounds = 0;
  const session = mount(t, [
    { ...text("pending", ""), snapshot: { type: "pending" }, children: [text("ok", "survives")] },
    { ...text("p2", ""), snapshot: { content: { type: "pending" } } },
  ], null, () => { rounds++; });
  const model = await session.extract();
  assert.equal(rounds, 60);
  assert.equal(model.pendingCount, 2);
  const prepared = await prepareAssets(model, pipeline(session));
  assert.equal(prepared.pendingCount, 2);
  assert.equal(prepared.counts.failed, 2);
  const zip = await zipOf(await buildArchive(model, prepared));
  assert.match(await zip.file("_export-report.md").async("text"), /未加载完成的内容块 2 个/);
  for (const output of [await zip.file("test.md").async("text"), await word(model, prepared.assets)]) {
    assert.match(output, /survives/);
    assert.equal(output.match(/此处内容未加载完成/g).length, 2);
  }
});

test("blank, missing, synthetic-looking and conflicting IDs never swap files across page, ZIP or Word", async (t) => {
  const children = [
    file("", "empty.pdf", "a"), file("  ", "spaces.pdf", "b"), file(undefined, "absent.pdf", "c"),
    file("root-0", "literal.pdf", "d"), file("dup", "first.pdf", "e", "1"),
    file("dup", "second.pdf", "e", "1"), file("dup", "first.pdf", "f", "1"),
    file("dup", "first.pdf", "e", "2"),
  ];
  const session = mount(t, children, async (url) => new Response(url, { headers: { "content-type": "application/pdf" } }));
  const model = await session.extract();
  const ids = model.root.children.map(({ id }) => id);
  assert.equal(new Set(ids).size, children.length);
  assert.ok(ids.every((id) => id.trim()));
  assert.deepEqual((await session.extract()).root.children.map(({ id }) => id), ids);
  const prepared = await prepareAssets(model, pipeline(session));
  assert.equal(prepared.counts.file, children.length);
  const zip = await zipOf(await buildArchive(model, prepared));
  const md = await zip.file("test.md").async("text");
  const paths = [...md.matchAll(/\]\(\.\/([^)]+)\)/g)].map((match) => match[1]);
  assert.equal(new Set(paths).size, children.length);
  for (const [i, path] of paths.entries()) {
    assert.equal(await zip.file(path).async("text"), children[i].snapshot.file.url);
  }
  const output = await word(model, (await prepareAssets(model, pipeline(session, "word"))).assets);
  for (const child of children) assert.ok(output.includes(child.snapshot.file.url));
  const raw = { root: { children }, pageUrl: doc };
  const direct = await prepareAssets(raw, pipeline(session));
  assert.equal(direct.assets.size, children.length);
  assert.equal(renderMarkdown(raw, direct.assets), md);
});

test("retry 404, empty, expired and network failures only against distinct native sources", async (t) => {
  const requested = [];
  const item = { type: "image", id: "img", snapshot: { image: {
    token: "token", name: "photo.png", download_url: host + "first", url: host + "second",
    src: host + "third", play_url: "https://example.com/foreign", origin_url: host + "fourth",
  } }, imageManager: { fetch: () => ({ src: host + "first" }) } };
  const session = mount(t, [item], async (url) => {
    requested.push(url);
    if (url === host + "first") return new Response(null, { status: 404 });
    if (url === host + "second") throw new TypeError("network");
    if (url === host + "third") return new Response(null, { headers: { "content-type": "image/png" } });
    return new Response("valid", { headers: { "content-type": "image/png" } });
  });
  const model = await session.extract();
  const prepared = await prepareAssets(model, pipeline(session));
  assert.deepEqual(requested, ["first", "second", "third", "fourth"].map((x) => host + x));
  assert.equal(prepared.counts.image, 1);
  assert.deepEqual(prepared.notices, []);
  assert.equal(renderMarkdown(model, prepared.assets), "![photo.png](./assets/photo.png)\n");
});

test("snapshot file 404 can recover from manager URL without probing foreign links", async (t) => {
  const requested = [];
  const item = file("doc", "item.pdf", "expired", "token");
  item.fileManager = { getDownloadUrl: async () => host + "fresh" };
  const session = mount(t, [item], async (url) => {
    requested.push(url);
    return url === host + "expired" ? new Response(null, { status: 404 }) : new Response("pdf");
  });
  const prepared = await prepareAssets(await session.extract(), pipeline(session));
  assert.equal(prepared.counts.file, 1);
  assert.deepEqual(requested, [host + "expired", host + "fresh"]);
});

test("DOM recovery is scoped to unambiguous IDs even for snapshot-only media types", async (t) => {
  const requested = [];
  const items = ["a", "b", "c"].map((path) => ({
    id: path === "c" ? "distinct" : "reused",
    snapshot: { type: "image", image: { name: path + ".png", url: host + path } },
  }));
  const session = mount(t, items, async (url) => {
    requested.push(url);
    if (url.endsWith("dom")) return new Response("valid", { headers: { "content-type": "image/png" } });
    return new Response(null, { status: 404 });
  });
  const css = globalThis.CSS;
  t.after(() => { globalThis.CSS = css; });
  globalThis.CSS = { escape: String };
  document.querySelector = () => ({ querySelector: (selector) => selector === "img" ? { src: host + "dom" } : null });
  const model = await session.extract();
  const prepared = await prepareAssets(model, pipeline(session));
  assert.deepEqual(requested, ["a", "b", "c", "dom"].map((path) => host + path));
  assert.equal(prepared.counts.failed, 2);
  assert.equal(prepared.counts.image, 1);
  const md = renderMarkdown(model, prepared.assets);
  assert.doesNotMatch(md, /assets\/(a|b)\.png/);
  assert.match(md, /assets\/c\.png/);
});

test("403 is terminal, failed signatures never enter Markdown, Word relationships or report", async (t) => {
  const requested = [];
  const images = ["denied", "expired", "manager"].map((id) => ({
    id, type: "image", snapshot: { image: {
      name: id + ".png", token: id, url: host + id + "?signature=secret", src: host + id + "-alt?sign=secret",
    } },
  }));
  images[2].imageManager = { fetch: () => { throw { status: 403 }; } };
  const session = mount(t, images, async (url) => {
    requested.push(url);
    return new Response(null, { status: url.startsWith(host + "denied") ? 403 : 404 });
  });
  const model = await session.extract();
  for (const format of ["markdown", "word"]) {
    requested.length = 0;
    const prepared = await prepareAssets(model, pipeline(session, format));
    assert.deepEqual(requested, [host + "denied?signature=secret", host + "expired?signature=secret", host + "expired-alt?sign=secret"]);
    assert.deepEqual(prepared.notices.map((item) => item.reason), ["403_forbidden", "http_404", "403_forbidden"]);
    const body = format === "word" ? await word(model, prepared.assets) : renderMarkdown(model, prepared.assets);
    for (const id of ["denied", "expired", "manager"]) assert.ok(body.includes(doc + "#" + id));
    assert.doesNotMatch(body, /secret|signature=|\/assets\//);
    if (format === "markdown") {
      const zip = await zipOf(await buildArchive(model, prepared));
      const report = await zip.file("_export-report.md").async("text");
      assert.match(report, /无下载权限/);
      assert.match(report, /404/);
      assert.doesNotMatch(report, /secret/);
    }
  }
});

test("ordered seq is bounded and scalar, entire model has a UTF-8 byte guard before IPC", async (t) => {
  const seq = {};
  seq.self = seq;
  const session = mount(t, [
    ...[seq, 5, "3", "x".repeat(1000), 4n, Infinity].map((value) => ({ type: "ordered", snapshot: { seq: value } })),
  ]);
  const model = await session.extract();
  assert.deepEqual(model.root.children.map((block) => block.snapshot.seq), ["", 5, "3", "", "", ""]);
  assert.doesNotThrow(() => JSON.stringify(model));
  window.PageMain.blockManager.rootBlockModel.children = [text("large", "大".repeat(Math.ceil(MAX_MODEL_BYTES / 3)))];
  await assert.rejects(session.extract(), /超过 16 MiB/);
});

test("each source preserves repeated positions and an empty container cannot hide a richer counterpart", async () => {
  const empty = { id: "group", type: "column", children: [] };
  const rich = { ...empty, children: [text("inside", "included")] };
  const repeated = text("same", "twice");
  const middle = text("middle", "between");
  for (const key of ["children", "synced_children", "inner"]) {
    const lists = { children: [empty], synced_children: [rich], inner: [empty] };
    lists[key].push(repeated, middle, repeated);
    const source = { type: "page", ...lists, innerBlockManager: { rootBlockModel: { children: lists.inner } } };
    assert.deepEqual(childrenOf(source), [rich, repeated, middle, repeated]);
    const root = normalizeBlock(source);
    assert.equal(renderMarkdown({ root }), "included\n\ntwice\n\nbetween\n\ntwice\n");
    assert.match(await word({ root }), /included[\s\S]*twice[\s\S]*between[\s\S]*twice/);
  }
  const one = text("id", "value");
  assert.deepEqual(childrenOf({ children: [one], synced_children: [one, one] }), [one, one]);
  assert.deepEqual(childrenOf({ children: [one, one], synced_children: [one] }), [one, one]);
  assert.deepEqual(childrenOf({ children: [text("id", "")], synced_children: [one] }), [one]);
  const wrap = (child) => ({ id: "outer", type: "column", children: [child] });
  const nested = { children: [wrap(empty)], synced_children: [wrap(rich)] };
  assert.equal(renderMarkdown({ root: normalizeBlock(nested) }), "included\n");
});

test("matched containers merge recursively by occurrence, keeping sample.mp4 and both paragraphs in ZIP and Word", async (t) => {
  const video = { id: "v", type: "video", snapshot: { video: { name: "sample.mp4", url: host + "sample.mp4" } } };
  const column = (...children) => ({ id: "column", type: "column", children });
  const grid = (...children) => ({ id: "grid", type: "grid", children });
  const original = grid(column(video), column(file("limited", "limited.pdf", "private")));
  const synced = grid(column(text("a", "第一段"), text("b", "第二段")), { ...column(), permissions: { download: false } });
  const block = { id: "sync", type: "synced_reference", children: [original], synced_children: [synced] };
  const requests = [];
  const session = mount(t, [block], async (url) => {
    requests.push(url);
    return new Response("video bytes", { headers: { "content-type": "video/mp4" } });
  });
  const model = await session.extract();
  const [first, second] = model.root.children[0].children[0].children;
  assert.deepEqual(first.children.map((node) => node.id), ["v", "a", "b"]);
  assert.equal(second.children[0].snapshot.file.blocked, true);
  const prepared = await prepareAssets(model, pipeline(session));
  const zip = await zipOf(await buildArchive(model, prepared));
  assert.equal(await zip.file("assets/sample.mp4").async("text"), "video bytes");
  const md = await zip.file("test.md").async("text");
  const xml = await word(model, (await prepareAssets(model, pipeline(session, "word"))).assets);
  assert.match(md, /\.\/assets\/sample\.mp4/);
  assert.ok(xml.includes(host + "sample.mp4"));
  for (const body of [md, xml]) {
    assert.match(body, /sample\.mp4[\s\S]*第一段[\s\S]*第二段/);
    assert.equal(body.match(/第一段|第二段/g).length, 2);
    assert.match(body, /无下载权限/);
  }
  assert.deepEqual(requests, [host + "sample.mp4"]);
  assert.deepEqual(original.children[0].children, [video]);
  synced.isAllDataReady = false;
  assert.equal(normalizeBlock(block).children[0].pending, true);
});

test("one page asset key per permission context survives serialization, even with denied first", async (t) => {
  const shared = file("same", "document.pdf", "same", "sameToken");
  const denied = { ...shared, canDownload: false };
  const requests = [];
  const session = mount(t, [
    { id: "branch1", type: "column", children: [denied] },
    { id: "branch2", type: "column", children: [shared] },
    { id: "branch3", type: "column", can_download: false, children: [shared] },
  ], async (url) => { requests.push(url); return new Response("document"); });
  const model = JSON.parse(JSON.stringify(await session.extract()));
  const [bad, good, inherited] = model.root.children.map((group) => group.children[0]);
  assert.notEqual(bad.id, good.id);
  assert.equal(inherited.id, bad.id);
  const opened = [];
  const io = pipeline(session);
  const result = await prepareAssets(model, { ...io, open: (id, limit) => { opened.push(id); return io.open(id, limit); } });
  assert.deepEqual(opened, [good.id]);
  assert.deepEqual(requests, [host + "same"]);
  assert.deepEqual([...result.assets.keys()], [bad.id, good.id]);
  assert.equal(result.assets.get(good.id).status, "packed");
  assert.equal(result.assets.get(bad.id).reason, "403_forbidden");
  const md = renderMarkdown(model, result.assets);
  assert.equal(md.match(/assets\/document\.pdf/g).length, 1);
  assert.equal(md.match(/无下载权限/g).length, 2);
});

test("fallback WebP and SVG in Word never reuse a failed signature, including a Blob fallback", async (t) => {
  const items = ["webp", "svg"].map((type) => ({ id: type, type: "image", snapshot: { image: {
    name: "test." + type, url: host + "bad?signature=dead-" + type,
    src: type === "webp" ? host + "working.webp" : "blob:https://team.feishu.cn/transient",
  } } }));
  const requested = [];
  const session = mount(t, items, async (url) => {
    requested.push(url);
    if (url.includes("dead")) return new Response(null, { status: 404 });
    return new Response("ok", { headers: { "content-type": url.startsWith("blob:") ? "image/svg+xml" : "image/webp" } });
  });
  const model = await session.extract();
  const result = await prepareAssets(model, pipeline(session, "word"));
  const xml = await word(model, result.assets);
  assert.equal(requested.length, 4);
  assert.equal(result.counts.link, 2);
  assert.doesNotMatch(xml, /dead-|signature=|blob:|page-secret/);
  assert.ok(xml.includes(host + "working.webp") || xml.includes(doc + "#webp"));
  assert.ok(xml.includes(doc + "#svg"));
});

test("foreign first is link-only after native candidates fail, never fetched instead of local media", async (t) => {
  const external = "https://cdn.example.org/file.mp4";
  const items = ["ok", "fail"].map((id) => ({ id, type: "video", snapshot: { video: {
    name: id + ".mp4", url: external, src: host + id,
  } } }));
  const requested = [];
  const session = mount(t, items, async (url) => {
    requested.push(url);
    if (url.endsWith("/fail")) return new Response(null, { status: 404 });
    return new Response("video", { headers: { "content-type": "video/mp4" } });
  });
  const model = await session.extract();
  const result = await prepareAssets(model, pipeline(session));
  assert.deepEqual(requested, [host + "ok", host + "fail"]);
  assert.equal(result.counts.video, 1);
  assert.equal(result.counts.link, 1);
  const md = renderMarkdown(model, result.assets);
  assert.ok(md.includes("./assets/ok.mp4"));
  assert.equal(md.split(external).length - 1, 1);
});
