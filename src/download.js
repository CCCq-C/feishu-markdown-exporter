// The offscreen page owns the job. Each short RPC can wake a fresh MV3 worker.
// Checking the ID also catches downloads that finish before the first observation.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const START_MS = 30000;
const STALL_MS = 120000;
const SEARCH_RETRIES = 3;
const MISSING_LIMIT = 5;
const UNCONFIRMED_MS = 15 * 60000;
const cleanups = new Set();

export const hasPendingDownloads = () => cleanups.size > 0;
export const waitForDownloads = () => Promise.allSettled(cleanups);

function defer(task) {
  cleanups.add(task);
  const done = () => cleanups.delete(task);
  task.then(done, done);
  return task;
}

async function bounded(request, ms, fallback) {
  let timeout;
  try {
    return await Promise.race([
      request,
      new Promise((resolve) => { timeout = setTimeout(() => resolve(fallback), ms); }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

// A dropped worker reply must not hold the only export slot indefinitely.
// Only a successful search with no matching record returns null.
async function query(rpc, type, id) {
  try {
    return await bounded(rpc(type, { id }), 5000);
  } catch {
    return undefined;
  }
}

function terminal(item) {
  return ["complete", "interrupted", "cancelled", "canceled"].includes(item?.state);
}

async function startDownload(url, filename, rpc) {
  const request = Promise.resolve(rpc("download", { url, filename }));
  const expired = Symbol("start timeout");
  const id = await bounded(request, START_MS, expired);
  if (id === expired) {
    // A timeout only ends the foreground job. Chrome may still return an ID.
    const late = request.then((lateId) => {
      // Pass the ID to the monitor immediately even if cancellation hangs.
      if (Number.isInteger(lateId)) void query(rpc, "cancel", lateId);
      return lateId;
    }, () => null);
    const pendingId = defer(bounded(late, UNCONFIRMED_MS));
    throw Object.assign(new Error("download_start_timeout"), { pendingId });
  }
  if (!Number.isInteger(id)) throw new Error("download_failed");
  return id;
}

async function cancelAndSettle(id, rpc, wait, reason) {
  // Cancellation can race completion. After the grace period, hand off
  // ownership of any active Blob without holding the export lock.
  await query(rpc, "cancel", id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await query(rpc, "search", id);
    if (result?.state === "complete") return result;
    if (terminal(result)) throw new Error(reason);
    await wait(1000);
  }
  throw Object.assign(new Error("cancel_timeout"), { pendingId: Promise.resolve(id) });
}

async function track(id, rpc, wait, onProgress) {
  let failures = 0, highWater = -1, idle = 0, lastProgress = Date.now();
  for (let round = 0; ; round++) {
    const item = await query(rpc, "search", id);
    if (terminal(item)) return item;
    if (!item) {
      if (++failures > SEARCH_RETRIES) return cancelAndSettle(id, rpc, wait, "download_unavailable");
    } else {
      failures = 0;
      if (item.bytesReceived > highWater) {
        highWater = item.bytesReceived;
        lastProgress = Date.now();
        idle = 0;
      }
      // A failing UI update cannot be allowed to dispose an in-use Blob.
      try { onProgress?.(item); } catch { /* Continue monitoring the download. */ }
    }
    if (Math.max(idle, Date.now() - lastProgress) >= STALL_MS) {
      return cancelAndSettle(id, rpc, wait, item?.paused ? "download_paused" : "download_stalled");
    }
    const delay = Math.min(250 + round * 100, 2000);
    await wait(delay);
    idle += delay;
  }
}

export async function downloadFile(url, filename, rpc, wait = sleep, onProgress) {
  const id = await startDownload(url, filename, rpc);
  const result = await track(id, rpc, wait, onProgress);
  if (result.state !== "complete") {
    const cancelled = result.error === "USER_CANCELED" || result.state.startsWith("cancel");
    throw new Error(cancelled ? "download_cancelled" : "download_interrupted");
  }
  if (!url.startsWith("blob:")) {
    const { bytesReceived, fileSize, mime } = result;
    if (!(bytesReceived > 0 || fileSize > 0) || bytesReceived === 0 || fileSize === 0) throw new Error("empty_download");
    const type = (mime || "").split(";")[0].trim().toLowerCase();
    if (/^(?:text\/(?:html|json)|application\/(?:xhtml\+xml|(?:[^/]+\+)?json))$/.test(type) ||
      (/\.(mp4|webm|mov|avi|mkv|m4v)$/i.test(filename) && type.startsWith("text/"))) {
      throw new Error("invalid_download");
    }
  }
  return result.filename || filename;
}

async function releaseWhenSettled(url, pendingId, rpc) {
  const id = await pendingId;
  if (Number.isInteger(id)) {
    // No answer, a missing search result and an acknowledged cancel are not
    // terminal observations. Retry independently of subsequent exports.
    let missing = 0, unconfirmed = 0;
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30000)) {
      const start = Date.now();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        timer?.unref?.();
      });
      const item = await query(rpc, "search", id);
      if (terminal(item)) break;
      // Five consecutive empty searches span 31 seconds. RPC errors get
      // a longer grace period. Never expire a confirmed active download.
      missing = item === null ? missing + 1 : 0;
      unconfirmed = item?.state === "in_progress" ? 0 : unconfirmed + Math.max(delay, Date.now() - start);
      if (missing >= MISSING_LIMIT || unconfirmed >= UNCONFIRMED_MS) break;
    }
  }
  URL.revokeObjectURL(url);
}

export async function saveBlob(blob, filename, rpc, wait, onProgress) {
  if (!blob?.size) throw new Error("没有可保存的内容。");
  const url = URL.createObjectURL(blob);
  let pendingId;
  try {
    return await downloadFile(url, filename, rpc, wait, onProgress);
  } catch (error) {
    pendingId = error?.pendingId;
    throw error;
  } finally {
    if (pendingId) defer(releaseWhenSettled(url, pendingId, rpc));
    else URL.revokeObjectURL(url);
  }
}

export async function readChunks(size, chunk) {
  const result = new Uint8Array(size);
  for (let offset = 0; offset < size;) {
    const encoded = await chunk(offset);
    if (!encoded || encoded.length > 1024 * 1024) throw new Error("expired_or_empty");
    const data = atob(encoded);
    if (!data.length || offset + data.length > size) throw new Error("expired_or_empty");
    for (let i = 0; i < data.length; i++) result[offset++] = data.charCodeAt(i);
  }
  return result;
}
