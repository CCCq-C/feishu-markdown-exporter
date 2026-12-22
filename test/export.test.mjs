import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { buildArchive } from "../src/archive.js";
import { LIMITS, prepareAssets, sanitizeFilename, uniqueFilename } from "../src/assets.js";
import { renderMarkdown } from "../src/markdown.js";
import { renderWord } from "../src/word.js";
import { normalizeBlock } from "../src/extractor.js";

const host = "https://team.feishu.cn/";
const doc = host + "docx/reader";
const model = (...children) => ({ title: "示例", pageUrl: doc, root: { type: "page", children } });
const text = (insert, attributes) => ({ type: "text", zone_state: { content: { ops: [{ insert, attributes }] } } });
const media = (id, type, name, url, extra) => ({ id, type, snapshot: { [type]: { name, url, ...extra } } });
const defaults = {
  open: async () => ({ size: 3 }),
  read: async () => Uint8Array.of(1, 2, 3),
  bypass: async () => { throw new Error("unexpected bypass"); },
};
async function unzip(blob) {
  return JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
}
async function wordOutput(input, assets) {
  const zip = await unzip(await renderWord(input, assets));
  return {
    xml: await zip.file("word/document.xml").async("text"),
    links: await zip.file("word/_rels/document.xml.rels").async("text"),
    zip,
  };
}

test("both renderers recover synced-only children, merge distinct branches and retain list children", async () => {
  const common = { ...text("common"), id: "same" };
  const input = model(
    { type: "synced_reference", children: [], synced_children: [text("sync-only")] },
    { type: "synced_reference", children: [common, text("regular")], synced_children: [common, text("second")] },
    { ...text("parent"), type: "bullet", children: [text("nested")] },
  );
  for (const body of [renderMarkdown(input), (await wordOutput(input)).xml]) {
    for (const value of ["common", "regular", "second", "sync-only", "parent", "nested"]) {
      assert.equal(body.split(value).length - 1, 1, value);
    }
  }
});

test("Markdown and Word link mention, preview, bookmark, embedded docs and tables without recursion", async () => {
  const blocks = ["link_preview", "bookmark", "url_card", "docx", "wiki", "sheet", "bitable", "whiteboard", "mindmap", "mention_doc"]
    .map((type) => normalizeBlock({ type, id: type, snapshot: { [type]: { title: "title-" + type, description: "desc-" + type, url: host + type } } }));
  const input = model(...blocks,
    text({ mention_doc: { title: "同事手册", url: doc } }),
    text("其他链接", { link: { link: host + "other" } }));
  const md = renderMarkdown(input);
  const { xml, links } = await wordOutput(input);
  for (const block of blocks) {
    for (const output of [md, xml]) {
      assert.ok(output.includes("title-" + block.type) || output.includes("title-" + block.type.replaceAll("_", "\\_")));
      assert.ok(output.includes("desc-" + block.type) || output.includes("desc-" + block.type.replaceAll("_", "\\_")));
    }
    for (const output of [md, links]) assert.ok(output.includes(host + block.type));
  }
  for (const output of [md, xml]) assert.match(output, /@同事手册/);
  for (const output of [md, links]) assert.ok(output.includes(doc) && output.includes(host + "other"));
});

test("sanitizes traversal, devices, control characters, case-insensitive duplicates and MIME suffixes", () => {
  assert.doesNotMatch(sanitizeFilename("../..\\x:*\u0000?\"<a>|."), /[\\/:*?"<>|\u0000]|\.\./);
  assert.equal(sanitizeFilename("CON.txt"), "_CON.txt");
  const names = new Set();
  assert.equal(uniqueFilename({ name: "a", mime: "application/pdf" }, names), "a.pdf");
  assert.equal(uniqueFilename({ name: "A.PDF" }, names), "A-1.PDF");
  assert.equal(uniqueFilename({ name: "a.pdf" }, names), "a-2.pdf");
  assert.ok(Buffer.byteLength(uniqueFilename({ name: "🌅".repeat(100) + ".jpg" }, names)) < 255);
});

test("one ZIP, STORE binary, ID-based encoded local paths even with remote or empty image URL, no success report", async () => {
  const first = media("a", "image", "猫 #50% (1).png", host + "temp.png?sign=secret");
  const input = model(first, media("ab", "image", "blank.png", "", { token: "t" }), { type: "column", children: [first] },
    media("v", "video", "movie.mp4", host + "video"), media("p", "file", "../spec.pdf", host + "spec"));
  const prepared = await prepareAssets(input, defaults);
  assert.deepEqual(prepared.counts, { image: 2, video: 1, file: 1, bypass: 0, link: 0, failed: 0 });
  const zip = await unzip(await buildArchive(input, prepared));
  assert.equal(Object.keys(zip.files).length, 6);
  assert.ok(zip.files["assets/"].dir);
  assert.equal(zip.file("_export-report.md"), null);
  const md = await zip.file("示例.md").async("text");
  assert.doesNotMatch(md, /https:|browser-asset|image-unavailable|\.\.\//);
  assert.match(md, /%E7%8C%AB%20%2350%25%20%281%29\.png/);
  assert.match(md, /!\[blank.png\]\(\.\/assets\/blank.png\)/);
  assert.match(md, /视频.*\.\/assets\/movie.mp4/);
  assert.match(md, /📎/);
  const paths = [...md.matchAll(/\]\(\.\/(assets\/[^)]+)\)/g)];
  assert.equal(paths.length, 5);
  for (const [, path] of paths) {
    const file = zip.file(decodeURIComponent(path));
    assert.ok(file);
    assert.equal(file._data.compression.magic, "\x00\x00");
    assert.deepEqual(await file.async("uint8array"), Uint8Array.of(1, 2, 3));
  }
});

test("per-resource failure isolation, empty image, blocked media, embeds, streams and unknown blocks are reported", async () => {
  const input = model(
    media("broken", "image", "bad.png", host + "forbidden"),
    media("empty", "image", "empty.png", ""),
    media("blocked", "file", "pay.pdf", host + "blocked", { can_download: false }),
    media("ok", "image", "ok.png", host + "ok"),
    media("outer", "video", "external", "https://vimeo.com/test"),
    media("m", "media", "hls", host + "media.m3u8?key=1"),
    media("d", "video", "dash", host + "dash.mpd"),
    { type: "iframe", snapshot: { iframe: { url: "https://youtube.com/embed/abc", title: "yt" } } },
    { type: "unrecognized" },
  );
  const opened = [];
  const prepared = await prepareAssets(input, { ...defaults, open: async (id) => {
    opened.push(id);
    if (id === "broken") throw new Error("403_forbidden");
    if (id === "empty") return null;
    return { size: 3 };
  } });
  assert.deepEqual(opened, ["broken", "empty", "ok"]);
  assert.deepEqual(prepared.counts, { image: 1, video: 0, file: 0, bypass: 0, link: 4, failed: 4 });
  const zip = await unzip(await buildArchive(input, prepared));
  const md = await zip.file("示例.md").async("text");
  const report = await zip.file("_export-report.md").async("text");
  assert.match(report, /无下载权限/);
  assert.match(report, /流媒体/);
  assert.match(report, /未支持的块/);
  assert.match(md, /empty.png/);
  assert.match(md, /流媒体/);
  assert.match(md, /youtube\.com/);
  assert.doesNotMatch(md, /https:\/\/team.feishu.cn\/forbidden/);
  assert.ok(md.includes(doc + "#broken"));
  assert.equal(md.match(/\.\/assets\//g).length, 1);
});

test("50/150 MiB defaults, individual and aggregate limits divert only native files and videos", async () => {
  assert.deepEqual(LIMITS, { file: 52428800, total: 157286400 });
  const input = model(
    media("big", "video", "video.mp4", host + "video", { size: 6 }),
    media("ok", "file", "doc.pdf", host + "doc"),
    media("more", "file", "audio.mp3", host + "audio"),
    media("bad", "image", "large.png", host + "large", { size: 77 }),
    media("interrupted", "file", "bad.zip", host + "bad", { size: 8 }),
    media("fb", "video", "outer", "https://example.com/file.mp4", { size: 77 }),
  );
  const bypassed = [];
  const prepared = await prepareAssets(input, {
    ...defaults, limits: { file: 5, total: 5 },
    bypass: async (url, filename) => {
      if (filename === "bad.zip") throw new Error("download_interrupted");
      bypassed.push(url);
      return "saved " + filename;
    },
  });
  assert.deepEqual(bypassed, [host + "video", host + "audio"]);
  assert.equal(prepared.counts.bypass, 2);
  assert.equal(prepared.counts.failed, 2);
  const zip = await unzip(await buildArchive(input, prepared));
  assert.deepEqual(Object.keys(zip.files).sort(), ["_export-report.md", "assets/", "assets/doc.pdf", "示例.md"]);
  const md = await zip.file("示例.md").async("text");
  assert.match(md, /已单独下载 saved video.mp4/);
  assert.ok(md.includes(host + "video"));
  assert.match(md, /下载中断/);
  assert.doesNotMatch(md, /assets\/(video|audio|large|bad)/);
});

test("Word embeds supported image types and preserves linked video, audio, attachments, embeds and missing pictures", async () => {
  const input = model(...["png", "jpeg", "bmp", "gif", "webp"].map((kind) => media(kind, "image", kind + " picture", host + kind)),
    media("x", "image", "unavailable", host + "missing"),
    media("m", "media", "clip.mp4", host + "clip"),
    media("f", "file", "book.xlsx", host + "book"),
    media("a", "file", "track.mp3", host + "track"),
    media("s", "video", "live", host + "live.m3u8"),
    { type: "iframe", snapshot: { url: "https://www.bilibili.com/video/sample" } });
  const result = await prepareAssets(input, {
    ...defaults, format: "word",
    open: async (id) => id === "x" ? null : { size: 3, mime: "image/" + id },
  });
  const { xml, zip, links } = await wordOutput(input, result.assets);
  assert.equal(zip.file(/^word\/media\/.+/).length, 4);
  assert.match(xml, /不支持该图片格式/);
  assert.match(xml, /地址失效/);
  for (const part of ["clip", "book", "track", "live.m3u8", "bilibili.com", "webp", doc + "#x"]) assert.ok(links.includes(part), part);
  assert.ok(!links.includes(host + "missing"));
});

test("empty documents fail and a reserved report name cannot overwrite content", async () => {
  const empty = model();
  await assert.rejects(buildArchive(empty, await prepareAssets(empty, defaults)), /没有可导出/);
  await assert.rejects(renderWord(empty), /没有可导出/);
  const input = { ...model(text("正文"), { type: "unknown" }), title: "_export-report" };
  const zip = await unzip(await buildArchive(input, await prepareAssets(input, defaults)));
  assert.ok(zip.file("_export-report-正文.md"));
  assert.ok(zip.file("_export-report.md"));
});

test("oversized resources still honor fresh permission checks and cannot divert to foreign hosts", async () => {
  const input = model(
    media("denied", "file", "denied.pdf", host + "denied", { size: LIMITS.file + 1 }),
    media("stream", "video", "stream", host + "stream"),
    media("bad", "video", "forged.mp4", host + "origin"),
    media("blob", "video", "transient", "blob:https://team.feishu.cn/example"),
  );
  const result = await prepareAssets(input, {
    ...defaults,
    open: async (id) => ({
      denied: { reason: "403_forbidden" },
      stream: { reason: "stream_only", url: host + "original.m3u8" },
      bad: { reason: "too_large", url: "https://example.org/foreign.mp4" },
      blob: { reason: "too_large" },
    })[id],
  });
  assert.deepEqual(result.notices.map(({ reason }) => reason), ["403_forbidden", "stream_only", "too_large", "too_large"]);
  const md = renderMarkdown(input, result.assets);
  assert.match(md, /original\.m3u8/);
  assert.doesNotMatch(md, /blob:|assets\/|foreign.mp4/);
});
