import test from "node:test";
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { setImmediate as flush } from "node:timers/promises";
import JSZip from "jszip";
import { downloadFile, hasPendingDownloads, saveBlob } from "../src/download.js";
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

test("persistent errors have bounded foreground retries and defer Blob release until recovery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let url, attempts = 0, cancelled = 0, waits = 0;
  let recovered = false;
  const promise = saveBlob(new Blob(["waiting"]), "x.zip", async (method, data) => {
    if (method === "download") { url = data.url; return 20; }
    if (recovered) return { state: "complete" };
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
  assert.equal(await (await fetch(url)).text(), "waiting");
  assert.equal(hasPendingDownloads(), true);
  recovered = true;
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(hasPendingDownloads(), false);
  await assert.rejects(fetch(url));
});

test("disappeared records and unresponsive Chrome calls eventually release Blobs and the offscreen hold", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const mode of ["missing", "error", "no ID"]) {
    let url, error;
    const job = saveBlob(new Blob(["data"]), "lost.zip", async (type, data) => {
      if (type === "download") {
        url = data.url;
        return mode === "no ID" ? new Promise(() => {}) : 25;
      }
      if (type === "cancel") return true;
      if (mode === "error") throw new Error("worker unavailable");
      return null;
    }, noSleep).catch((e) => { error = e; });
    await flush();
    if (mode === "no ID") t.mock.timers.tick(30000);
    await job;
    assert.equal(error.message, mode === "no ID" ? "download_start_timeout" : "cancel_timeout");
    assert.ok(resolveObjectURL(url));
    for (const ms of [1000, 2000, 4000, 8000, 16000]) {
      assert.equal(hasPendingDownloads(), true);
      t.mock.timers.tick(ms);
      await flush();
    }
    if (mode !== "missing") {
      assert.ok(resolveObjectURL(url));
      t.mock.timers.tick(15 * 60000);
      await flush();
    }
    assert.equal(resolveObjectURL(url), undefined, mode);
    assert.equal(hasPendingDownloads(), false, mode);
  }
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

test("startup timeout releases the job, cancels a late ID and retains its Blob until termination", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let url, respond, cancelled, state = "in_progress", error;
  const first = saveBlob(new Blob(["delayed"]), "slow.zip", async (method, data) => {
    if (method === "download") {
      url = data.url;
      return new Promise((resolve) => { respond = resolve; });
    }
    if (method === "cancel") {
      cancelled = data.id;
      return new Promise(() => {});
    }
    if (method === "search") return { state };
  }).catch((e) => { error = e; });
  await flush();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(error?.message, "download_start_timeout");
  await first;
  assert.equal(hasPendingDownloads(), true);
  assert.ok(resolveObjectURL(url));
  const second = await saveBlob(new Blob(["next"]), "next.zip", async (type) => type === "download" ? 22 : { state: "complete" });
  assert.equal(second, "next.zip");
  t.mock.timers.tick(15 * 60000 - 1000);
  respond(21);
  await flush();
  assert.equal(cancelled, 21);
  assert.ok(resolveObjectURL(url));
  t.mock.timers.tick(2000);
  await flush();
  assert.ok(resolveObjectURL(url));
  state = "interrupted";
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(hasPendingDownloads(), false);
  assert.equal(resolveObjectURL(url), undefined);
});

test("late rejected start releases a Blob only after failure is known", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let url, rejectStart, failure;
  const job = saveBlob(new Blob(["file"]), "x.zip", (_, data) => {
    url = data.url;
    return new Promise((resolve, reject) => { rejectStart = reject; });
  }).catch((error) => { failure = error; });
  await flush();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(failure?.message, "download_start_timeout");
  await job;
  assert.ok(resolveObjectURL(url));
  rejectStart(new Error("Chrome rejected the download"));
  await flush();
  assert.equal(resolveObjectURL(url), undefined);
});

test("cancel timeout does not revoke an active Blob even after the popup summary expires", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let url, state = "in_progress", cancels = 0;
  const rpc = async (type, data) => {
    if (type === "download") { url = data.url; return 23; }
    if (type === "cancel") { cancels++; return true; }
    return { state, bytesReceived: 12, paused: true };
  };
  await assert.rejects(saveBlob(new Blob(["file"]), "x.zip", rpc, noSleep), /cancel_timeout/);
  assert.equal(hasPendingDownloads(), true);
  assert.equal(cancels, 1);
  assert.ok(resolveObjectURL(url));
  t.mock.timers.tick(600000);
  await flush();
  assert.ok(resolveObjectURL(url));
  state = "complete";
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(hasPendingDownloads(), false);
  assert.equal(resolveObjectURL(url), undefined);
});
