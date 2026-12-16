const { withoutLocalPaths } = require("./lib/log");

// Step 02: build lecture.mp3 from an Adobe Connect archive.
// Every microphone of the meeting is put on the session timeline and mixed into one file.
// Reads the archive from ../input, writes to ../output/<date>/<start (length)>/.
// The shared resolver finds FFmpeg and FFprobe.
//
// Usage (run inside the scripts folder): node 2-build-audio.js
//
// The start time of every .flv comes from input/mainstream.xml (streamAdded -> startTime).

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { encodeWithProgress } = require("./lib/progress");
const { IN, sessionDir, ffmpegPath, ffprobePath } = require("./lib/session");

const OUT = sessionDir(); // ../output/<date>/<start (length)>
const OUT_NAME = "lecture.mp3";
const FFMPEG = ffmpegPath();
const FFPROBE = ffprobePath();

const mainXml = path.join(IN, "mainstream.xml");
if (!fs.existsSync(mainXml)) {
  console.error("mainstream.xml not found");
  process.exit(1);
}
const xml = fs.readFileSync(mainXml, "utf8");

// file name -> first start offset in ms
const starts = new Map();
const streamRe =
  /<startTime><!\[CDATA\[(\d+)\]\]><\/startTime>\s*<streamId><!\[CDATA\[([^\]]*)\]\]><\/streamId>\s*<streamName><!\[CDATA\[([^\]]*)\]\]><\/streamName>\s*<streamPublisherID><!\[CDATA\[(\d+)\]\]><\/streamPublisherID>\s*<streamType><!\[CDATA\[([^\]]*)\]\]><\/streamType>/g;
let m;
while ((m = streamRe.exec(xml))) {
  const start = +m[1];
  const file = m[3].replace(/^\//, "");
  if (!file.startsWith("cameraVoip")) continue;
  if (!fs.existsSync(path.join(IN, file + ".flv"))) continue;
  if (!starts.has(file) || start < starts.get(file)) starts.set(file, start);
}

// keep only the files that really hold audio
function audioInfo(file) {
  const r = spawnSync(FFPROBE, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type:format=duration", "-of", "csv=p=0", path.join(IN, file + ".flv")], {
    encoding: "utf8",
  });
  const [type, duration] = (r.stdout || "").trim().split(/\r?\n/);
  return { hasAudio: type === "audio", seconds: Number(duration) || 0 };
}

const inputs = [...starts.entries()]
  .map(([file, start]) => ({ file, start, ...audioInfo(file) }))
  .filter(({ hasAudio }) => hasAudio)
  .sort((a, b) => a.start - b.start);

if (!inputs.length) {
  console.error("no microphone with audio found");
  process.exit(1);
}

const cmd = [FFMPEG, "-hide_banner", "-y"];
for (const i of inputs) cmd.push("-i", path.join(IN, i.file + ".flv"));

const parts = [];
inputs.forEach((i, n) => {
  parts.push(`[${n}:a]aresample=44100,adelay=${i.start}|${i.start}[a${n}]`);
});
parts.push(
  inputs.map((_, n) => `[a${n}]`).join("") +
    `amix=inputs=${inputs.length}:duration=longest:normalize=0,alimiter=limit=0.95[aout]`
);

fs.mkdirSync(OUT, { recursive: true });
const target = path.join(OUT, OUT_NAME);
cmd.push(
  "-filter_complex", parts.join(";"),
  "-map", "[aout]",
  "-c:a", "libmp3lame",
  "-b:a", "128k",
  target
);

const expectedSeconds = inputs.every(({ seconds }) => seconds > 0)
  ? Math.max(...inputs.map(({ start, seconds }) => start / 1000 + seconds))
  : 0;
encodeWithProgress(cmd, expectedSeconds).then((r) => {
  if (r.status !== 0) {
    console.error("ffmpeg failed for", OUT_NAME);
    console.error(withoutLocalPaths((r.stderr || "").split("\n").slice(-6).join("\n")));
    process.exit(r.status === null ? 1 : r.status);
  }
  console.log(`${inputs.length} microphones -> ${OUT_NAME}`, (fs.statSync(target).size / 1048576).toFixed(1) + " MB");
}).catch((error) => {
  console.error(withoutLocalPaths(error.message));
  process.exitCode = 1;
});
