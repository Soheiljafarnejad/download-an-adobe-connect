const { withoutLocalPaths } = require("./lib/log");

// Run every step in order and build all outputs in ../output/<date of the session>/<start (length)>/.
// The folder name is the date of the session, for example: دوشنبه، 23 آذر 1405
// Reads the archive from ../input.
// Clear downloaded input only after a fully successful run.
//
// Usage (run inside the scripts folder):
//   node run.js                 // asks for a link, downloads it, then builds all outputs
//   node run.js --skip-download // use the files that are already in ../input
//
// When a step fails:
//   - a needed step (00, 02) stops the run and the half made folder is removed
//   - a step that nothing else needs (01, 03, 04, 05, 06) is skipped, the run goes on
//
// Steps:
//   0-download.js           asks for a link, clears input, unpacks the archive there
//   1-parse-streams.js      list the streams (report only)
//   2-build-audio.js        lecture.mp3          (03 needs this file)
//   3-make-screenshare.js   screenshare.mp4
//   4-extract-chat.js       chat.txt + chat-files/
//   5-check-webcam.js       webcam/
//   6-check-fileshare.js    uploaded-files/

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { IN, OUT_ROOT, inputEntries, sessionDir } = require("./lib/session");

const HERE = __dirname;

const skipDownload = process.argv.includes("--skip-download");
let recording;

const steps = [
  { name: "00 download (original ZIP)", args: ["0-download.js"], skip: skipDownload, needed: true },
  { name: "01 stream list (report details)", args: ["1-parse-streams.js"] },
  { name: "02 audio (lecture.mp3)", args: ["2-build-audio.js"], needed: true }, // 03 reads lecture.mp3
  { name: "03 screen share (screenshare.mp4)", args: ["3-make-screenshare.js"] },
  { name: "04 chat (chat.txt, chat-files/)", args: ["4-extract-chat.js"] },
  { name: "05 webcam (webcam/)", args: ["5-check-webcam.js"] },
  { name: "06 uploaded files (uploaded-files/)", args: ["6-check-fileshare.js"] },
  { name: "07 Share Pod documents (shared-documents/)", args: ["7-extract-shared-documents.js"] },
];

function clearInput() {
  for (const name of inputEntries()) fs.rmSync(path.join(IN, name), { recursive: true, force: true });
}

// remove the files that were written from "since" on
function removeNewest(dir, since) {
  if (!fs.existsSync(dir) || dir === OUT_ROOT) return;
  for (const name of fs.readdirSync(dir)) {
    if (path.extname(name).toLowerCase() === ".zip") continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).mtimeMs >= since) fs.rmSync(p, { recursive: true, force: true });
  }
}

// ---------- before the run: input must be empty, or hold the archive for --skip-download ----------
if (skipDownload && !inputEntries().length) {
  console.error("input is empty and --skip-download was given. Nothing to build.");
  console.error("Run without the flag: node run.js   (it asks for a link and downloads the archive)");
  process.exit(1);
}

const run = steps.filter((s) => !s.skip);

// A stopped run must not leave a half made folder.
function cleanPartial(since) {
  const dir = sessionDir();
  if (dir === OUT_ROOT || !fs.existsSync(dir)) return;
  removeNewest(dir, since);
  if (!fs.readdirSync(dir).length) {
    fs.rmSync(dir, { recursive: true, force: true });
    const parent = path.dirname(dir);
    if (parent !== OUT_ROOT && fs.existsSync(parent) && !fs.readdirSync(parent).length) fs.rmdirSync(parent);
  }
}

const started = Date.now();
const results = steps.map((step) => ({
  name: step.name,
  status: step.skip ? "Skipped" : "Not run",
  missing: 0,
  details: "",
}));

function writeSummary() {
  const issues = results.filter(({ status }) => ["Failed", "Incomplete", "No files available"].includes(status));
  const missing = issues.reduce((total, result) => total + result.missing, 0);
  const report = ["# Recording report", ""];
  if (issues.length === 0) {
    report.push("No missing or failed outputs.");
  } else {
    if (missing > 0) report.push(`Files not downloaded: **${missing}**`, "");
    for (const { name, status, details } of issues) {
      report.push(`- **${name}** — ${status}`);
      const lines = details.split("\n");
      const errors = status === "Incomplete"
        ? lines.filter((line) => line.startsWith("fail: "))
        : status === "Failed" ? lines.slice(-3) : [];
      for (const line of errors.filter(Boolean)) report.push("  - " + line);
      report.push("");
    }
  }
  const dir = sessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  fs.writeFileSync(file, report.join("\n") + "\n", "utf8");
}

function runStep(step, tag, live) {
  const progress = process.stdout.isTTY || process.env.PROGRESS === "1";
  return new Promise((resolve) => {
    const child = spawn(process.execPath, step.args, {
      cwd: HERE,
      stdio: live ? ["inherit", "inherit", "inherit", "ipc"] : ["ignore", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        STEP_LABEL: live ? tag : "",
        ...(step.args[0] === "7-extract-shared-documents.js" && recording ? {
          ADOBE_RECORDING_ORIGIN: recording.origin,
          ADOBE_RECORDING_SESSION: recording.session || "",
        } : {}),
      },
    });
    let stdout = "";
    let stderr = "";
    let error;
    let progressWidth = 0;
    child.stdout?.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("message", ({ progress: message, recording: source }) => {
      if (live && source) recording = source;
      if (!progress || typeof message !== "string") return;
      const line = tag + " ... " + message;
      progressWidth = Math.max(progressWidth, line.length);
      process.stdout.write("\r" + line.padEnd(progressWidth));
    });
    child.on("error", (failure) => { error = failure; });
    child.on("close", (status) => {
      if (progressWidth) process.stdout.write("\r" + " ".repeat(progressWidth) + "\r" + tag + " ... ");
      resolve({ status, stdout, stderr, error });
    });
  });
}

async function main() {
  const linkIndex = process.argv.indexOf("--recording-url");
  if (linkIndex !== -1) {
    const link = new URL(process.argv[linkIndex + 1]);
    if (!["http:", "https:"].includes(link.protocol) || link.username || link.password) {
      throw new Error("Use an HTTP(S) recording URL without embedded credentials.");
    }
    if (skipDownload) recording = { origin: link.origin, session: link.searchParams.get("session") };
    else run[0].args.push(link.href);
  }
  for (const [i, step] of run.entries()) {
    const result = results[steps.indexOf(step)];
    const tag = `[${i + 1}/${run.length}] ${step.name}`;

    const live = step.args[0] === "0-download.js";
    process.stdout.write(tag + " ... ");

    const t0 = Date.now();
    const r = await runStep(step, tag, live);

    const output = (r.stdout || "").split(/\r?\n/);
    const missing = output.findLast((line) => /^REPORT_FAILED_DOWNLOADS=\d+$/.test(line));
    result.missing = missing ? Number(missing.split("=")[1]) : 0;
    const noOutput = output.includes("REPORT_NO_OUTPUT");
    const text = withoutLocalPaths([
      output.filter((line) => !/^REPORT_(?:FAILED_DOWNLOADS=\d+|NO_OUTPUT)$/.test(line)).join("\n"),
      r.stderr,
      r.error?.message,
    ].filter(Boolean).join("\n").trim());
    result.details = text.split("\n").map((line) =>
      line.startsWith("fail: ") ? line : line.replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, "$1")
    ).join("\n");
    if (r.status === 0) {
      result.status = result.missing ? "Incomplete" : noOutput ? "No files available" : "OK";
      console.log(`${result.status} (${Math.round((Date.now() - t0) / 1000)}s)`);
      continue;
    }

    result.status = "Failed";
    if (step.needed) {
      // another step needs the file this step makes: stop here
      console.log("failed");
      if (text) console.log(text.split("\n").map((l) => "    " + l).join("\n"));
      console.error(`stopped at "${step.name}" (exit code ${r.status === null ? "?" : r.status})`);
      cleanPartial(started);
      writeSummary();
      process.exit(1);
    }

    // nothing needs this step: skip it and go on
    console.log("failed (skipped)");
    if (text) console.log(text.split("\n").map((l) => "    " + l).join("\n"));
    removeNewest(sessionDir(), t0);
  }

  const failed = results.filter(({ status }) => status === "Failed" || status === "Incomplete");
  writeSummary();
  if (!skipDownload && failed.length === 0) clearInput();

  const sec = Math.round((Date.now() - started) / 1000);
  console.log(`Finished in ${sec}s.`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(withoutLocalPaths(error.message));
  process.exitCode = 1;
});
