const { withoutLocalPaths } = require("./lib/log");

// Step 00: download one Adobe Connect recording into ../input.
// Run this before 1-parse-streams.js. run.js calls it first and asks for the link.
//
// What it does:
//   1. asks for a recording link (paste it, then press Enter)
//   2. keeps only the host and the recording id, keeps session when present and drops the other query values
//   3. builds the download link:  https://<host>/<id>/output/name.zip?download=zip
//   4. downloads the zip to a temp file and checks that it is a real zip
//   5. clears ../input (only after a good download)
//   6. unpacks the ZIP into ../input and saves the original under ../output
//
// Usage (run inside the scripts folder):
//   node 0-download.js
//   node 0-download.js "https://host/id/?proto=true"

const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const AdmZip = require("adm-zip");
const { downloadFile } = require("./lib/download");
const { IN, inputEntries, sessionDir } = require("./lib/session");

const ZIP_NAME = "name.zip"; // the file name the server uses for the archive

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

// "https://host/id/?proto=true" -> { url, id, session }
function buildUrl(link) {
  let u;
  try {
    u = new URL(link);
  } catch {
    throw new Error("Invalid recording URL.");
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) { throw new Error("Use an HTTP(S) recording URL without embedded credentials."); }
  const id = u.pathname.split("/").filter(Boolean).pop();
  if (!id) throw new Error("No recording ID in the URL.");
  u.pathname = "/" + id + "/output/" + ZIP_NAME;
  const session = u.searchParams.get("session");
  u.search = "download=zip";
  if (session) u.searchParams.set("session", session);
  u.hash = "";
  return { url: u.toString(), id, session };
}

// Unpack with adm-zip: pure JavaScript, so it works on Windows and on Linux.
function unzip(zip, dest) {
  try {
    new AdmZip(zip).extractAllTo(dest, true);
    return true;
  } catch (e) {
    console.error(withoutLocalPaths(e.message));
    return false;
  }
}

function mb(bytes) {
  return (bytes / 1048576).toFixed(2) + " MB";
}

async function download(url, dest, session) {
  let total = 0;
  const started = Date.now();
  const live = process.stdout.isTTY === true || process.env.PROGRESS === "1";
  // run.js passes its step line, so the progress line keeps the same look
  const label = process.env.STEP_LABEL ? process.env.STEP_LABEL + " ... " : "";
  const tick = live
    ? setInterval(() => {
        const size = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
        const secs = (Date.now() - started) / 1000;
        const speed = secs > 0.5 ? size / secs / 1048576 : 0;
        const pct = total ? " (" + Math.floor((size / total) * 100) + "%)" : "";
        const bar = total ? " " + mb(size) + " / " + mb(total) + pct : " " + mb(size);
        process.stdout.write("\r" + label + "downloading" + bar + "   " + speed.toFixed(1) + " MB/s     ");
      }, 200)
    : null;

  try {
    await downloadFile(url, dest, { timeoutMs: 3_600_000, session, onSize: (size) => { total = size; } });
  } catch (error) {
    fs.rmSync(dest, { force: true });
    throw error;
  } finally {
    if (tick) {
      clearInterval(tick);
      process.stdout.write("\r" + " ".repeat(label.length + 72) + "\r" + label);
    }
  }
}

async function main() {
  const link = process.argv[2] || (await ask("recording link (paste it, then press Enter): "));
  if (!link) {
    console.error("no link given");
    process.exit(1);
  }

  const { url, id, session } = buildUrl(link);

  const tmpZip = path.join(os.tmpdir(), "connect-" + id + ".zip");
  fs.rmSync(tmpZip, { force: true });
  await download(url, tmpZip, session);
  const size = fs.existsSync(tmpZip) ? fs.statSync(tmpZip).size : 0;

  const isZip = size > 0 && fs.readFileSync(tmpZip, { encoding: null, flag: "r" }).subarray(0, 2).toString() === "PK";
  if (!isZip) {
    console.error("\nThe server did not send a zip file. The recording may require authentication.");
    console.error("Check that the link is valid and that its session has not expired.");
    console.error("input was not changed.");
    fs.rmSync(tmpZip, { force: true });
    process.exit(1);
  }

  // good files are in hand: now clear input
  fs.mkdirSync(IN, { recursive: true });
  const old = inputEntries();
  for (const name of old) fs.rmSync(path.join(IN, name), { recursive: true, force: true });

  if (!unzip(tmpZip, IN)) {
    fs.rmSync(tmpZip, { force: true });
    console.error("Could not extract the recording ZIP.");
    process.exit(1);
  }

  try {
    const dir = sessionDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(tmpZip, path.join(dir, id + ".zip"));
    if (process.send) process.send({ recording: { origin: new URL(url).origin, session } });
  } finally {
    fs.rmSync(tmpZip, { force: true });
  }
}

main().catch((error) => {
  console.error("Download failed:", withoutLocalPaths(error.message));
  process.exitCode = 1;
});
