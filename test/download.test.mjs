import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { downloadFile, saveBlob } from "../src/download.js";
import { LIMITS, prepareAssets } from "../src/assets.js";
import { buildArchive } from "../src/archive.js";

const noSleep = async () => {};
const source = "https://a.feishu.cn/file/movie";

test("paused and stalled downloads cancel after 120 seconds without progress, not after a fixed job duration", async () => {
  for (const paused of [true, false]) {
    let elapsed = 0, cancelCount = 0, searches = 0, changedAt;
    const observed = [];
    const rpc = async (type, data) => {
      if (type === "download") return 12;
      assert.equal(data.id, 12);
      if (type === "cancel") { cancelCount++; return true; }
      if (cancelCount) return { state: "interrupted", error: "USER_CANCELED" };
      if (++searches > 200) assert.fail("unbounded polling");
      if (elapsed >= 90000) changedAt ??= elapsed;
      return { state: "in_progress", bytesReceived: changedAt ? 6 : 1, totalBytes: 8, paused: paused && !!changedAt };
    };
    await assert.rejects(downloadFile(source, "movie.mp4", rpc, async (ms) => { elapsed += ms; }, (item) => observed.push(item)),
      paused ? /download_paused/ : /download_stalled/);
    assert.equal(cancelCount, 1);
    assert.ok(elapsed - changedAt >= 120000 && elapsed - changedAt <= 122000);
    assert.equal(observed.at(-1).paused, paused);
    assert.equal(observed.at(-1).bytesReceived, 6);
    assert.equal(observed.at(-1).totalBytes, 8);
  }
});

test("temporary search errors and missing observations keep Blob valid until complete", async () => {
  let url, searches = 0;
  const result = await saveBlob(new Blob(["zip"]), "x.zip", async (method, data) => {
    if (method === "download") { url = data.url; return 14; }
    assert.equal(method, "search");
    if (++searches === 1) throw new Error("worker restarted");
    if (searches === 2) return null;
    return { state: "complete", filename: "renamed.zip" };
  }, async () => { assert.equal(await (await fetch(url)).text(), "zip"); });
  assert.equal(result, "renamed.zip");
  assert.equal(searches, 3);
  await assert.rejects(fetch(url));
});

test("persistent errors have bounded retries and cancellation grace before releasing the Blob", async () => {
  let url, attempts = 0, cancelled = 0, waits = 0;
  const promise = saveBlob(new Blob(["waiting"]), "x.zip", async (method, data) => {
    if (method === "download") { url = data.url; return 20; }
    if (method === "cancel") cancelled++;
    else attempts++;
    throw new Error("worker not reachable");
  }, async () => {
    waits++;
    assert.equal(await (await fetch(url)).text(), "waiting");
  });
  await assert.rejects(promise, /cancel_timeout/);
  assert.equal(cancelled, 1);
  assert.equal(attempts, 9);
  assert.equal(waits, 8);
  await assert.rejects(fetch(url));
});

test("user cancellation terminates polling and a completion racing cancellation is honored", async () => {
  await assert.rejects(downloadFile(source, "file", async (method) => method === "download" ? 4 :
    { state: "interrupted", error: "USER_CANCELED" }, noSleep), /download_cancelled/);
  let cancelled = false;
  assert.equal(await downloadFile(source, "file", async (method) => {
    if (method === "download") return 4;
    if (method === "cancel") { cancelled = true; return true; }
    return cancelled ? { state: "complete", bytesReceived: 16 } : null;
  }, noSleep), "file");
});

test("empty, JSON, HTML and invalid video bypasses are failures in the counts and ZIP report", async () => {
  const results = [
    { bytesReceived: 0, mime: "video/mp4" }, { bytesReceived: 9, fileSize: 0 },
    { bytesReceived: 9, mime: "application/json; charset=utf-8" }, { bytesReceived: 19, mime: "application/problem+json" },
    { bytesReceived: 200, mime: "text/html" }, { bytesReceived: 24, mime: "text/plain" },
  ];
  const input = { title: "errors", pageUrl: "https://a.feishu.cn/wiki/doc", root: { children: results.map((_, i) =>
    ({ type: "file", id: String(i), snapshot: { file: { name: i + ".mp4", url: source, size: LIMITS.file + 1 } } })) } };
  let n = 0;
  const prepared = await prepareAssets(input, {
    open: async () => ({ reason: "too_large", url: source }),
    bypass: (url, filename) => downloadFile(url, filename, async (method) => method === "download" ? 1 :
      { state: "complete", ...results[n++] }, noSleep),
  });
  assert.equal(prepared.counts.bypass, 0);
  assert.equal(prepared.counts.failed, results.length);
  const zip = await JSZip.loadAsync(await (await buildArchive(input, prepared)).arrayBuffer());
  const report = await zip.file("_export-report.md").async("text");
  assert.equal(report.match(/下载文件为空/g).length, 2);
  assert.equal(report.match(/非媒体内容/g).length, 4);
  assert.doesNotMatch(await zip.file("errors.md").async("text"), /已单独下载/);
});
