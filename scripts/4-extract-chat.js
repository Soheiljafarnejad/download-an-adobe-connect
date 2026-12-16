const { withoutLocalPaths } = require("./lib/log");

// Step 04: make a clean chat log from ../input/document-metadata.xml.
// Writes chat.txt and downloads the links to the folder "chat-files" of the same output folder.
//
// Usage (run inside the scripts folder): node 4-extract-chat.js

const fs = require("fs");
const os = require("os");
const { randomUUID } = require("node:crypto");
const path = require("path");
const { IN, sessionDir } = require("./lib/session");

const OUT = sessionDir(); // ../output/<date of the session>

const SRC = ["document-metadata.xml", "sco_metadata.xml"]
  .map((f) => path.join(IN, f))
  .find((p) => fs.existsSync(p));
if (!SRC) {
  console.error("document-metadata.xml not found");
  process.exit(1);
}

const xml = fs.readFileSync(SRC, "utf8");
const re = /<section type="chat" position="(\d+)">\s*<content>([\s\S]*?)<\/content>/g;
const items = [];
let m;
while ((m = re.exec(xml))) {
  const text = m[2]
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ") // collapse spaces the recorder added
    .trim();
  // "sendMessage6" is an internal player marker, not chat text
  if (!text || text === "sendMessage6") continue;
  items.push({ pos: +m[1], text });
}
items.sort((a, b) => a.pos - b.pos);

function hms(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return [h, mm, ss].map((x) => String(x).padStart(2, "0")).join(":");
}

const pad = String(items.length).length;
const lines = [
  "chat log / متن چت جلسه",
  "source: input/" + path.basename(SRC),
  "messages: " + items.length,
  "time = position in the recording",
  "",
  "no.  time      message",
  "---  --------  " + "-".repeat(40),
];
items.forEach((it, i) => {
  lines.push(String(i + 1).padStart(pad, " ") + "  " + hms(it.pos) + "  " + it.text);
});

const dest = path.join(OUT, "chat.txt");
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(dest, lines.join("\n") + "\n", "utf8");
console.log("wrote", path.basename(dest), "-", items.length, "messages");

// ---------- links in the chat: download them into the folder "chat-files" ----------
const { downloadFile } = require("./lib/download");
const { showProgress } = require("./lib/progress");
const DOWN = path.join(OUT, "chat-files");

function safeName(u) {
  let name;
  try {
    name = decodeURIComponent(new URL(u).pathname.split("/").filter(Boolean).pop() || "");
  } catch {
    name = "";
  }
  if (!name) name = "file-" + Date.now();
  name = name.replace(/^[0-9a-f]{6}_\d{2,3}(?=[^_]+\.)/i, "");
  return name.replace(/[\\/:*?"<>|]/g, "-");
}

const urls = [...new Set(items.map((i) => i.text).filter((t) => /^https?:\/\/\S+$/.test(t)))];
async function downloadLinks() {
  let failedDownloads = 0;
  let checked = 0;
  const update = () => showProgress(`${checked}/${urls.length} checked, ${failedDownloads} failed`);
  if (urls.length) update();
  for (const url of urls) {
    const saved = safeName(url);
    if (fs.existsSync(path.join(DOWN, saved))) {
      console.log("skip (exists):", saved);
      checked++;
      update();
      continue;
    }
    const tmp = path.join(os.tmpdir(), "connect-chat-" + randomUUID() + ".bin");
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
