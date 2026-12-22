import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";
import JSZip from "jszip";
import { setTimeout as wait } from "node:timers/promises";

// Run the bundled entry points in independent contexts. No browser profile,
// network, or filesystem downloads are involved.
test("popup request to worker, page, offscreen and download preserves bytes and releases the Blob", async (t) => {
  const { outputFiles } = await build({
    entryPoints: ["src/background.js", "src/offscreen.js", "src/extractor.js"],
    outdir: "build", target: "chrome120", format: "iife", bundle: true, write: false,
  });
  const script = (name) => outputFiles.find(({ path }) => path.endsWith(name)).text;
  const id = "test";
  const getURL = (path) => "chrome-extension://test/" + path;
  const tab = { id: 17, url: "https://team.feishu.cn/docx/abc" };
  const source = "https://team.feishu.cn/media/native.mp4";
  const bytes = new Uint8Array(1024 * 1024 + 1).fill(23);
  const requests = [], saved = [], handlers = {}, expirations = [], direct = [];
  const blobs = new Map();
  const rootBlockModel = {
    type: "page", zoneState: { allText: "原文" }, children: [
      { type: "synced_reference", children: [], innerBlockManager: { rootBlockModel: { children: [
        { id: "m", type: "file", snapshot: { file: { token: "mediaToken", name: "sample.mp4", size: bytes.length } },
          fileManager: { fetch({ token }, _, callback) { assert.equal(token, "mediaToken"); callback({ src: source }); } } },
        { id: "f", type: "file", snapshot: { file: { name: "error.pdf", url: "https://team.feishu.cn/fail" } } },
        { id: "i", type: "image", snapshot: { image: { name: "ok.png", url: "https://team.feishu.cn/cover" } } },
        { id: "v", type: "iframe", snapshot: { iframe: { url: "https://vimeo.com/abc" } } },
      ] } } },
    ],
  };
  const page = vm.createContext({
    URL, Blob, btoa, AbortController, clearTimeout, location: new URL(tab.url),
    setTimeout: (fn, ms) => ms === 300 ? queueMicrotask(fn) : setTimeout(fn, ms),
    window: { PageMain: { blockManager: { rootBlockModel } } }, document: { querySelector: () => null },
    fetch: async (url) => {
      requests.push(url);
      if (url === source) return new Response(bytes, { headers: { "Content-Type": "video/mp4" } });
      if (url.endsWith("fail")) return new Response(null, { status: 403 });
      return new Response(Uint8Array.of(137, 80, 78, 71), { headers: { "Content-Type": "image/png" } });
    },
  });
  function runtime(name) {
    return {
      id, getURL,
      onMessage: { addListener: (listener) => { handlers[name] = listener; } },
      getContexts: async () => handlers.offscreen ? [{}] : [],
      sendMessage: (message) => new Promise((resolve) => {
        handlers[message.target](JSON.parse(JSON.stringify(message)), { id, url: getURL(name + ".html") },
          (value) => resolve(JSON.parse(JSON.stringify(value))));
      }),
    };
  }
  class LocalURL extends URL {
    static createObjectURL(blob) {
      const url = "blob:" + getURL("archive");
      blobs.set(url, blob);
      return url;
    }
    static revokeObjectURL(url) { blobs.delete(url); }
  }
  const offscreen = vm.createContext({
    chrome: { runtime: runtime("offscreen") }, URL: LocalURL, Blob, atob, TextEncoder, TextDecoder,
    setTimeout: (callback, ms) => ms === 180000 ? expirations.push(callback) : setTimeout(callback, ms).unref(),
    clearTimeout, setImmediate, clearImmediate,
  });
  offscreen.window = offscreen.self = offscreen;
  const worker = {
    runtime: runtime("worker"),
    tabs: { query: async () => [tab] },
    offscreen: {
      createDocument: async () => vm.runInContext(script("offscreen.js"), offscreen),
      closeDocument: async () => { delete handlers.offscreen; },
    },
    scripting: { executeScript: async ({ target, world, files, func, args }) => {
      assert.equal(target.tabId, tab.id);
      assert.equal(world, "MAIN");
      if (files) {
        vm.runInContext(script("extractor.js"), page);
        return [{ documentId: "same-doc" }];
      }
      assert.equal(target.documentIds[0], "same-doc");
      const result = await vm.runInContext("(" + func.toString() + ")", page)(...args);
      return [{ result }];
    } },
    downloads: {
      download: async ({ url, filename }) => {
        if (url.startsWith("https:")) {
          direct.push(filename);
          return 100 + direct.length;
        }
        saved.push({ filename, data: await blobs.get(url).arrayBuffer() });
        return saved.length;
      },
      search: async ({ id }) => {
        if (id > 100) return [{ state: "complete", bytesReceived: id === 101 ? 0 : 21,
          mime: id === 101 ? "video/mp4" : "application/json", filename: direct[id - 101] }];
        return [{ state: "complete", filename: "C:\\Downloads\\" + saved[id - 1].filename }];
      },
    },
  };
  vm.runInNewContext(script("background.js"), { chrome: worker, URL });
  const popup = runtime("popup");
  async function run(format) {
    const start = await popup.sendMessage({ target: "worker", type: "start", format });
    assert.ok(start.value?.running, JSON.stringify(start));
    for (let i = 0; i < 300; i++) {
      await wait(10);
      const { value } = await popup.sendMessage({ target: "worker", type: "status" });
      if (!value.running) {
        assert.match(value.text, /已保存/);
        assert.equal(blobs.size, 0);
        assert.equal(page.__feishuMarkdownExtractor, undefined);
        return value.text;
      }
    }
    assert.fail("job timed out");
  }
  assert.match(await run("markdown"), /失败 1/);
  assert.equal(saved[0].filename, "原文.zip");
  const zip = await JSZip.loadAsync(saved[0].data, { checkCRC32: true });
  assert.deepEqual(await zip.file("assets/sample.mp4").async("uint8array"), bytes);
  assert.match(await zip.file("原文.md").async("text"), /assets\/ok.png/);
  assert.match(await zip.file("_export-report.md").async("text"), /无下载权限/);
  assert.match(await run("word"), /内嵌图片 1/);
  assert.equal(saved[1].filename, "原文.docx");
  assert.ok((await JSZip.loadAsync(saved[1].data, { checkCRC32: true })).file("word/document.xml"));
  assert.deepEqual(requests, [source, "https://team.feishu.cn/fail", "https://team.feishu.cn/cover", "https://team.feishu.cn/cover"]);
  rootBlockModel.children = [
    { id: "p", type: "text", snapshot: { type: "pending" } },
    ...["empty", "json"].map((id) => ({ id, type: "video", snapshot: {
      video: { name: id + ".mp4", url: source + "?sign=test-" + id, size: 60000000 },
    } })),
  ];
  const summary = await run("markdown");
  assert.match(summary, /单独下载 0，.*失败 3/);
  assert.match(summary, /未加载完成的内容块 1 个/);
  assert.deepEqual(direct, ["empty.mp4", "json.mp4"]);
  const partial = await JSZip.loadAsync(saved[2].data);
  const report = await partial.file("_export-report.md").async("text");
  assert.match(report, /未加载完成的内容块 1 个/);
  assert.match(report, /下载文件为空/);
  assert.match(report, /非媒体内容/);
  assert.doesNotMatch(await partial.file("原文.md").async("text"), /sign=test/);
  expirations[0]();
  const latest = await popup.sendMessage({ target: "worker", type: "status" });
  assert.equal(latest.value.generation, 3);
  assert.equal(latest.value.text, summary);
  expirations.at(-1)();
  assert.equal((await popup.sendMessage({ target: "worker", type: "status" })).value, null);

  async function verifyIdleCleanup(missing) {
    rootBlockModel.children = [{ id: "body", type: "text", zoneState: { allText: "body" } }];
    const timers = new Map();
    const schedule = offscreen.setTimeout;
    offscreen.setTimeout = (fn, ms) => {
      if (![30000, 180000, 1000, 2000, 4000, 8000, 16000].includes(ms)) return schedule(fn, ms);
      timers.set(ms, fn);
      return -1;
    };
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    let late, cancelled;
    worker.downloads.download = () => new Promise((resolve) => { late = resolve; });
    worker.downloads.cancel = async (id) => { cancelled = id; };
    worker.downloads.search = async () => missing ? [] : [{ state: "interrupted" }];
    await popup.sendMessage({ target: "worker", type: "start", format: "markdown" });
    for (let i = 0; i < 200 && !late; i++) await wait(5);
    assert.ok(late);
    timers.get(30000)();
    await flush();
    const status = await popup.sendMessage({ target: "worker", type: "status" });
    assert.equal(status.value.running, false);
    assert.match(status.value.text, /30 秒/);
    timers.get(180000)();
    await flush();
    assert.ok(handlers.offscreen);
    assert.equal(blobs.size, 1);
    late(123);
    await flush();
    assert.equal(cancelled, 123);
    for (const delay of missing ? [1000, 2000, 4000, 8000, 16000] : [1000]) {
      assert.ok(handlers.offscreen);
      assert.equal(blobs.size, 1);
      timers.get(delay)();
      await flush();
    }
    assert.equal(blobs.size, 0);
    assert.equal((await popup.sendMessage({ target: "worker", type: "status" })).value, null);
    offscreen.setTimeout = schedule;
  }
  await t.test("a timed-out start frees the job but keeps the offscreen Blob alive past idle expiry", () => verifyIdleCleanup(false));
  await t.test("deleted download history releases the Blob and automatically closes the idle document", () => verifyIdleCleanup(true));
});
