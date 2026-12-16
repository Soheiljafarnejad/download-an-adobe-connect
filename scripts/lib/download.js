const fs = require("node:fs");
const { pipeline } = require("node:stream/promises");

async function fetchRecording(url, session, signal) {
  const origin = new URL(url).origin;
  let target = url;
  const headers = session ? { Cookie: "BREEZESESSION=" + encodeURIComponent(session) } : {};

  for (let redirects = 0; redirects <= 20; redirects++) {
    const response = await fetch(target, { headers, redirect: "manual", signal });
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;

    await response.body?.cancel();
    const next = new URL(location, target);
    if (next.origin !== origin || next.username || next.password) {
      throw new Error("Recording redirect points to a different origin or contains credentials.");
    }
    target = next;
  }
  throw new Error("Too many recording redirects.");
}

async function downloadError(response) {
  let reason = "";
  if (response.status === 500 && response.headers.get("content-type")?.includes("text/html") && response.body) {
    const reader = response.body.getReader();
    try {
      const first = await reader.read();
      const html = first.value ? Buffer.from(first.value.subarray(0, 8192)).toString("utf8") : "";
      if (/<title>\s*Not Authorized\s*<\/title>/i.test(html)) reason = " (Not Authorized)";
    } finally {
      await reader.cancel();
    }
  } else {
    await response.body?.cancel();
  }
  return new Error(`HTTP ${response.status}${reason}`);
}

async function downloadFile(url, destination, { timeoutMs, onSize, session, sameOrigin } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const response = session || sameOrigin
    ? await fetchRecording(url, session, signal)
    : await fetch(url, { signal });
  if (response.status !== 200 || !response.body) {
    throw await downloadError(response);
  }
  const total = response.headers.has("content-encoding")
    ? 0
    : Number(response.headers.get("content-length")) || 0;
  onSize?.(total);
  await pipeline(response.body, fs.createWriteStream(destination, { flags: "wx" }));
  return response.url;
}

module.exports = { downloadFile, fetchRecording };
