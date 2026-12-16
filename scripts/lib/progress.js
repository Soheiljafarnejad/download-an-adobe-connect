const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

function showProgress(message) {
  if (process.send) process.send({ progress: message });
}

function encodeWithProgress([ffmpeg, ...args], seconds) {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, ["-nostats", "-progress", "pipe:1", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let lastPercent = -1;
    let error;
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-16_384);
    });
    if (Number.isFinite(seconds) && seconds > 0) showProgress("0%");
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (!Number.isFinite(seconds) || seconds <= 0 || !/^out_time_us=\d+$/.test(line)) return;
      const percent = Math.min(99, Math.floor(Number(line.slice(12)) / (seconds * 10_000)));
      if (percent > lastPercent) {
        lastPercent = percent;
        if (percent > 0) showProgress(percent + "%");
      }
    });
    child.on("error", (failure) => { error = failure; });
    child.on("close", (status) => {
      if (status === 0) showProgress("100%");
      resolve({ status, stderr: error ? stderr + "\n" + error.message : stderr });
    });
  });
}

module.exports = { encodeWithProgress, showProgress };
