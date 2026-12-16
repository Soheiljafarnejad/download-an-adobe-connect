const { withoutLocalPaths } = require("./lib/log");

// Step 05: look for teacher webcam video in the archive.
// Every cameraVoip stream holds the microphone of one user. Some recorders also put a
// video track there (the user turned the webcam on). This step asks ffprobe for the video
// track of each cameraVoip file and reports the result.
//
// Prints details for the combined report.
// If a video track exists, it cuts that track to ../output/<date>/webcam/<file>.mp4.
//
// Usage (run inside the scripts folder): node 5-check-webcam.js

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { showProgress } = require("./lib/progress");
const { IN, sessionDir, ffmpegPath, ffprobePath } = require("./lib/session");

const OUT = sessionDir(); // ../output/<date of the session>
const FFMPEG = ffmpegPath();
const FFPROBE = ffprobePath();

const mainXml = path.join(IN, "mainstream.xml");
if (!fs.existsSync(mainXml)) {
  console.error("mainstream.xml not found");
  process.exit(1);
}
const xml = fs.readFileSync(mainXml, "utf8");

// start time of every camera stream, from a file name -> session milliseconds
const starts = new Map();
const re =
  /<startTime><!\[CDATA\[(\d+)\]\]><\/startTime>\s*<streamId><!\[CDATA\[([^\]]*)\]\]><\/streamId>\s*<streamName><!\[CDATA\[([^\]]*)\]\]><\/streamName>\s*<streamPublisherID><!\[CDATA\[(\d+)\]\]><\/streamPublisherID>\s*<streamType><!\[CDATA\[([^\]]*)\]\]><\/streamType>/g;
let m;
while ((m = re.exec(xml))) {
  const file = m[3].replace(/^\//, "");
  if (!file.startsWith("cameraVoip") || !m[5].includes("cameraVoip")) continue;
  if (!starts.has(file) || +m[1] < starts.get(file)) starts.set(file, +m[1]);
}

const files = [...starts.keys()].filter((f) => fs.existsSync(path.join(IN, f + ".flv")));
const withVideo = [];
const rows = [];

if (files.length) showProgress(`0/${files.length} checked`);
for (const [index, f] of files.entries()) {
  const p = path.join(IN, f + ".flv");
  const r = spawnSync(FFPROBE, ["-v", "error", "-select_streams", "v", "-show_entries", "stream=codec_name,width,height,nb_frames", "-of", "csv=p=0", p], {
    encoding: "utf8",
  });
  showProgress(`${index + 1}/${files.length} checked`);
  const info = (r.stdout || "").trim();
  if (info) withVideo.push({ file: f, info });
  rows.push(`${withVideo.some((w) => w.file === f) ? "video" : "audio only"}  ${f}  ${(starts.get(f) / 1000).toFixed(1)}s  ${info}`);
}

const lines = [
  "webcam report / گزارش وبکم",
  "source: input/mainstream.xml + input/cameraVoip_*.flv",
  "camera streams found: " + files.length,
  "streams with video: " + withVideo.length,
  "",
  ...rows,
  "",
  withVideo.length
    ? "The webcam was on in the streams marked 'video'. Video files are in output/webcam/."
    : "The webcam was off in this session. There is no teacher video.",
];
console.log(lines.join("\n"));

if (!withVideo.length) {
  console.log("no webcam video in this archive - nothing to build");
  console.log("REPORT_NO_OUTPUT");
  process.exit(0);
}

const DIR = path.join(OUT, "webcam");
fs.mkdirSync(DIR, { recursive: true });
showProgress(`0/${withVideo.length} videos saved`);
for (const [index, w] of withVideo.entries()) {
  const out = path.join(DIR, w.file + ".mp4");
  console.log("cut", w.file, "->", path.basename(out));
  const r = spawnSync(FFMPEG, ["-hide_banner", "-y", "-i", path.join(IN, w.file + ".flv"), "-map", "0:v", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", out], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  if (r.status !== 0) {
    if (!fs.readdirSync(DIR).length) fs.rmdirSync(DIR);
    console.error("failed:", w.file);
    if (r.stderr) console.error(withoutLocalPaths(r.stderr.split("\n").slice(-8).join("\n")));
    process.exit(r.status === null ? 1 : r.status);
  }
  showProgress(`${index + 1}/${withVideo.length} videos saved`);
}
