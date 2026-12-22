// The offscreen page owns the job. Each short RPC can wake a fresh MV3 worker.
// Checking the ID also catches downloads that finish before the first observation.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const START_MS = 30000;
const STALL_MS = 120000;
const SEARCH_RETRIES = 3;
const cleanups = new Set();

export const hasPendingDownloads = () => cleanups.size > 0;

function defer(task) {
  cleanups.add(task);
  const done = () => cleanups.delete(task);
  task.then(done, done);
  return task;
}

// A dropped worker reply must not hold the only export slot indefinitely.
async function query(rpc, type, id) {
  let timeout;
  try {
    return await Promise.race([
      rpc(type, { id }),
      new Promise((resolve) => { timeout = setTimeout(() => resolve(null), 5000); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function terminal(item) {
  return ["complete", "interrupted", "cancelled", "canceled"].includes(item?.state);
}

async function startDownload(url, filename, rpc) {
  const request = Promise.resolve(rpc("download", { url, filename }));
  const expired = Symbol("start timeout");
  let timer;
  try {
    const id = await Promise.race([request, new Promise((resolve) => {
      timer = setTimeout(() => resolve(expired), START_MS);
    })]);
    if (id === expired) {
      // A timeout only ends the foreground job. Chrome may still return an ID.
      const pendingId = defer(request.then(async (lateId) => {
        if (Number.isInteger(lateId)) await query(rpc, "cancel", lateId);
        return lateId;
      }, () => null));
      throw Object.assign(new Error("download_start_timeout"), { pendingId });
    }
    if (!Number.isInteger(id)) throw new Error("download_failed");
    return id;
  } finally {
    clearTimeout(timer);
  }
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
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30000)) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        timer?.unref?.();
      });
      if (terminal(await query(rpc, "search", id))) break;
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
