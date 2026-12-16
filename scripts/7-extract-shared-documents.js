const { withoutLocalPaths } = require("./lib/log");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const AdmZip = require("adm-zip");
const { IN, sessionDir } = require("./lib/session");
const { downloadFile, fetchRecording } = require("./lib/download");
const { showProgress } = require("./lib/progress");

const sourceFile = /\.(?:pdf|ppt|pptx|ppc)$/i;
const maxSourceFileBytes = 256 * 1024 * 1024;

function getDocumentIds() {
  const xml = fs.readFileSync(path.join(IN, "mainstream.xml"), "utf8");
  const descriptors = xml.matchAll(/<documentDescriptor\b[^>]*>([\s\S]*?)<\/documentDescriptor>/gi);
  return [...new Set([...descriptors].flatMap(([, descriptor]) =>
    [...descriptor.matchAll(/<scoID>\s*(?:<!\[CDATA\[)?(\d+)(?:\]\]>)?\s*<\/scoID>/gi)]
      .map(([, id]) => id)
  ))];
}

async function sourceUrl(recording, id, session) {
  const api = new URL("/api/xml", recording);
  api.searchParams.set("action", "sco-info");
  api.searchParams.set("sco-id", id);
  if (session) api.searchParams.set("session", session);

  const response = await fetchRecording(api, session, AbortSignal.timeout(30_000));
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("sco-info HTTP " + response.status);
  }
  const xml = await response.text();
  const status = xml.match(/<status\b[^>]*\bcode=["']([^"']+)["']/i)?.[1];
  if (status !== "ok") throw new Error("sco-info: " + (status || "invalid response"));
  const value = xml.match(/<url-path>\s*(?:<!\[CDATA\[)?([^<\]]+)(?:\]\]>)?\s*<\/url-path>/i)?.[1];
  if (!value) throw new Error("sco-info returned no content path");
  const target = new URL(value.trim(), recording);
  if (target.origin !== recording.origin || target.username || target.password) {
    throw new Error("Content path points outside the recording origin");
  }

  target.pathname = target.pathname.replace(/\/+$/, "") + "/source/name.zip";
  target.search = "download=zip";
  target.hash = "";
  if (session) target.searchParams.set("session", session);
  return target;
}

function safeDocumentName(entry) {
  const name = path.win32.basename(entry.entryName).replace(/[<>:"/\\|?*\x00-\x1f]/g, "-");
  if (!sourceFile.test(name)) return "";
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(name) ? "_" + name : name;
}

async function main() {
  const ids = getDocumentIds();
  if (!ids.length) {
    console.log("REPORT_NO_OUTPUT");
    return;
  }
  const origin = process.env.ADOBE_RECORDING_ORIGIN;
  if (!origin) {
    console.log(
      "fail: Share Pod document IDs " + ids.join(", ") +
      " | Provide the recording link with npm run process -- --recording-url"
    );
    console.log("REPORT_FAILED_DOWNLOADS=" + ids.length);
    return;
  }

  const recording = new URL(origin);
  const session = process.env.ADOBE_RECORDING_SESSION || "";
  const output = path.join(sessionDir(), "shared-documents");
  let failed = 0;
  let checked = 0;
  const progress = () => showProgress(`${checked}/${ids.length} checked, ${failed} failed`);
  progress();
  for (const id of ids) {
    const destination = path.join(output, id);
    if (fs.existsSync(destination) && fs.readdirSync(destination).some((name) => sourceFile.test(name))) {
      checked++;
      progress();
      continue;
    }
    const temporary = path.join(os.tmpdir(), "connect-document-" + randomUUID() + ".zip");
    let url;
    try {
      url = await sourceUrl(recording, id, session);
      await downloadFile(url, temporary, { timeoutMs: 120_000, session, sameOrigin: true });
      const entries = new AdmZip(temporary).getEntries()
        .filter((entry) => !entry.isDirectory)
        .map((entry) => ({ entry, name: safeDocumentName(entry) }))
        .filter(({ name }) => name);
      if (!entries.length) throw new Error("No PPT, PPTX or PDF source in the archive");
      const names = new Set();
      for (const { entry, name } of entries) {
        if (names.has(name.toLowerCase())) throw new Error("Duplicate source filename");
        if (entry.header.size > maxSourceFileBytes) throw new Error("Source document exceeds 256 MiB");
        names.add(name.toLowerCase());
      }
      for (const { entry, name } of entries) {
        const data = entry.getData();
        fs.mkdirSync(destination, { recursive: true });
        fs.writeFileSync(path.join(destination, name), data);
      }
    } catch (error) {
      failed++;
      // Source URLs can carry the recording session. The report keeps only the public URL.
      if (url) url.searchParams.delete("session");
      console.log("fail: SCO " + id + " | " + withoutLocalPaths(error.message) + (url ? " | " + url.href : ""));
    } finally {
      fs.rmSync(temporary, { force: true });
      checked++;
      progress();
    }
  }
  console.log("REPORT_FAILED_DOWNLOADS=" + failed);
}

main().catch((error) => {
  console.error(withoutLocalPaths(error.message));
  process.exitCode = 1;
});
