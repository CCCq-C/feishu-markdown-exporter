import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";

async function workerFixture() {
  const { outputFiles } = await build({ entryPoints: ["src/background.js"], format: "iife", bundle: true, write: false });
  const getURL = (name) => "chrome-extension://test/" + name;
  let listener, current, state, creates = 0, closes = 0, generation = 0;
  const chrome = {
    runtime: {
      id: "test", getURL,
      onMessage: { addListener: (fn) => { listener = fn; } },
      getContexts: async () => current ? [current] : [],
      sendMessage: async ({ type }) => {
        if (type === "run" && !state?.running) state = { generation: ++generation, running: true };
        return state;
      },
    },
    tabs: { query: async () => [{ id: 1, url: "https://t.feishu.cn/docx/current" }] },
    offscreen: {
      async createDocument() {
        await Promise.resolve();
        if (current) throw new Error("duplicate offscreen document");
        current = { documentId: "doc-" + ++creates };
        generation = 0;
      },
      async closeDocument() {
        await Promise.resolve();
        state = current = null;
        closes++;
      },
    },
    downloads: {
      search: async () => [{ state: "in_progress", paused: true, bytesReceived: 10, totalBytes: 100, fileSize: -1 }],
      cancel: async (id) => assert.equal(id, 13),
    },
  };
  function restart() { vm.runInNewContext(outputFiles[0].text, { chrome, URL }); }
  restart();
  const send = (type, data = {}, doc = current?.documentId, fromPopup = false) => new Promise((resolve, reject) => {
    const origin = fromPopup || ["status", "start"].includes(type) ? "popup.html" : "offscreen.html";
    listener({ type, target: "worker", ...data }, { id: "test", url: getURL(origin), documentId: doc },
      ({ error, value }) => error ? reject(new Error(error)) : resolve(value));
  });
  return { send, restart, finish: () => { state.running = false; }, stats: () => [creates, closes] };
}

test("concurrent admissions create one document, worker restart and delayed dispose cannot close a new job", async () => {
  const { send, restart, finish, stats } = await workerFixture();
  const jobs = await Promise.all(Array.from({ length: 20 }, () => send("start")));
  assert.ok(jobs.every((job) => job.generation === 1));
  assert.deepEqual(stats(), [1, 0]);
  finish();
  const [job, closed] = await Promise.all([send("start"), send("dispose", { generation: 1 })]);
  assert.equal(job.generation, 2);
  assert.equal(closed, false);
  restart();
  assert.equal(await send("dispose", { generation: 2 }), false);
  finish();
  assert.equal(await send("dispose", { generation: 1 }), false);
  assert.deepEqual(stats(), [1, 0]);
  const [disposed, next] = await Promise.all([send("dispose", { generation: 2 }), send("start")]);
  assert.equal(disposed, true);
  assert.equal(next.generation, 1);
  finish();
  assert.equal(await send("dispose", { generation: 1 }, "doc-1"), false);
  assert.deepEqual(stats(), [2, 1]);
  assert.equal(await send("dispose", { generation: 1 }, "doc-2"), true);
  assert.deepEqual(stats(), [2, 2]);
});

test("worker forwards paused and byte counts, restricts cancellation to the offscreen caller", async () => {
  const { send } = await workerFixture();
  const result = await send("search", { id: 13 });
  assert.deepEqual([result.paused, result.bytesReceived, result.totalBytes, result.fileSize], [true, 10, 100, -1]);
  assert.equal(await send("cancel", { id: 13 }), true);
  await assert.rejects(send("cancel", { id: 13 }, undefined, true), /非法来源/);
  await assert.rejects(send("cancel", { id: "bad" }), /无效下载编号/);
});
