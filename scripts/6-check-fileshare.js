const { withoutLocalPaths } = require("./lib/log");

// Step 06: look for files the presenter uploaded to the pod "Files".
// The pod writes its state in input/ftfileshare*.xml (setfileInfo_so). This step reads those
// events, prints what was found and downloads every link it finds.
//
// Prints details for the combined report.
// Downloads into ../output/<date>/uploaded-files/
//
// Usage (run inside the scripts folder): node 6-check-fileshare.js

const fs = require("fs");
const os = require("os");
const { randomUUID } = require("node:crypto");
const path = require("path");
const { downloadFile } = require("./lib/download");
const { showProgress } = require("./lib/progress");
const { IN, sessionDir } = require("./lib/session");

const OUT = sessionDir(); // ../output/<date of the session>
const DOWN = path.join(OUT, "uploaded-files");

const podFiles = fs.existsSync(IN)
  ? fs.readdirSync(IN).filter((f) => /^ft.*fileshare.*\.xml$/i.test(f) || /^ftcontent.*\.xml$/i.test(f))
  : [];
if (!podFiles.length) {
  console.error("no ft*fileshare*.xml found");
  process.exit(1);
}

// Every setfileInfo_so event: the values the pod stored about the uploaded file.
const names = new Set();
const urls = new Set();
const events = [];

for (const f of podFiles) {
  const xml = fs.readFileSync(path.join(IN, f), "utf8");
  const blocks = xml.match(/<Message[\s\S]*?<\/Message>/g) || [];
  for (const b of blocks) {
    if (!b.includes("setfileInfo_so")) continue;
    if (b.includes("__registerSo__")) continue; // only the player setup, no file data
    const values = [...b.matchAll(/<String><!\[CDATA\[([^\]]*)\]\]><\/String>/g)]
      .map((x) => x[1].trim())
      .filter((v) => v && v !== "setfileInfo_so" && v !== "playEvent");
    events.push({ file: f, values });
    for (const v of values) {
      if (/^(https?:)?\/\//i.test(v)) urls.add(v.startsWith("//") ? "https:" + v : v);
      else if (/\.[a-z0-9]{2,5}$/i.test(v)) names.add(v);
    }
  }
}

const lines = [
  "uploaded files report / گزارش فایل‌های آپلودشده",
  "source: " + podFiles.map((f) => "input/" + f).join(", "),
  "setfileInfo_so events: " + events.length,
  "file names: " + names.size,
  "links: " + urls.size,
  "",
  "events:",
  ...events.map((e) => `  ${e.file}: ${e.values.length ? e.values.join(" | ") : "(empty)"}`),
  "",
  "names:",
  ...(names.size ? [...names].map((n) => "  " + n) : ["  (none)"]),
  "",
  "links:",
  ...(urls.size ? [...urls].map((u) => "  " + u) : ["  (none)"]),
  "",
  events.length && !names.size && !urls.size
    ? "The Files pod has empty notes only. No uploaded file is in this archive."
    : "Files were found. Look in output/uploaded-files/.",
];
console.log(lines.join("\n"));

if (!urls.size) {
  console.log("no link to download - nothing to build");
  console.log("REPORT_NO_OUTPUT");
  process.exit(0);
}

// ---------- download the links ----------
function safeName(u) {
  let name = "";
  try {
    name = decodeURIComponent(new URL(u).pathname.split("/").filter(Boolean).pop() || "");
  } catch {}
  name = name.replace(/^[0-9a-f]{6}_\d{2,3}(?=[^_]+\.)/i, "");
  return (name || "file-" + Date.now()).replace(/[\\/:*?"<>|]/g, "-");
}

async function downloadLinks() {
  let failedDownloads = 0;
  let checked = 0;
  const update = () => showProgress(`${checked}/${urls.size} checked, ${failedDownloads} failed`);
  if (urls.size) update();
  for (const url of urls) {
    const saved = safeName(url);
    if (fs.existsSync(path.join(DOWN, saved))) {
      console.log("skip (exists):", saved);
      checked++;
      update();
      continue;
    }
    const tmp = path.join(os.tmpdir(), "connect-files-" + randomUUID() + ".bin");
    try {
      const finalUrl = await downloadFile(url, tmp, { timeoutMs: 120_000 });
      const name = finalUrl && finalUrl !== url ? safeName(finalUrl) : saved;
      const target = path.join(DOWN, name);
      fs.mkdirSync(DOWN, { recursive: true });
      fs.copyFileSync(tmp, target);
      console.log("saved:", name, fs.statSync(target).size, "bytes");
    } catch (error) {
      failedDownloads++;
      console.log("fail:", saved, "|", withoutLocalPaths(error.message), "|", url);
    } finally {
      fs.rmSync(tmp, { force: true });
      checked++;
      update();
    }
  }
  console.log("REPORT_FAILED_DOWNLOADS=" + failedDownloads);
}

downloadLinks().catch((error) => {
  console.error(withoutLocalPaths(error.message));
  process.exitCode = 1;
});
