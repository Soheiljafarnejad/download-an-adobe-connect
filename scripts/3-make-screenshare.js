const { withoutLocalPaths } = require("./lib/log");

// Step 03: make screenshare.mp4 from the screen share streams of the archive.
// The video comes from input/screenshare_*.flv, the sound comes from lecture.mp3
// (run 2-build-audio.js first). The start time of every screen share comes from input/mainstream.xml.
//
// A meeting can hold more than one screenshare stream, and some of them are empty (no video).
// This step keeps only the streams that really have a picture.
//
// Usage (run inside the scripts folder): node 3-make-screenshare.js

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { encodeWithProgress } = require("./lib/progress");
const { IN, sessionDir, ffmpegPath, ffprobePath } = require("./lib/session");

const OUT = sessionDir(); // ../output/<date>/<start (length)>
const FFMPEG = ffmpegPath();
const FFPROBE = ffprobePath();

const xml = fs.readFileSync(path.join(IN, "mainstream.xml"), "utf8");
const re =
  /<startTime><!\[CDATA\[(\d+)\]\]><\/startTime>\s*<streamId><!\[CDATA\[([^\]]*)\]\]><\/streamId>\s*<streamName><!\[CDATA\[([^\]]*)\]\]><\/streamName>\s*<streamPublisherID><!\[CDATA\[(\d+)\]\]><\/streamPublisherID>\s*<streamType><!\[CDATA\[([^\]]*)\]\]><\/streamType>/g;
const starts = new Map();
let m;
while ((m = re.exec(xml))) {
  const file = m[3].replace(/^\//, "");
  if (file.startsWith("screenshare") && !starts.has(file)) starts.set(file, +m[1]);
}

// keep only the files that exist and have a video track
function videoSeconds(file) {
  const r = spawnSync(
    FFPROBE,
    ["-v", "error", "-select_streams", "v", "-show_entries", "stream=codec_type:format=duration", "-of", "default=nw=1:nk=1", path.join(IN, file + ".flv")],
    { encoding: "utf8" }
  );
  const out = (r.stdout || "").trim();
  if (!out.includes("video")) return 0;
  const d = parseFloat(out.split(/\r?\n/).find((l) => /^[\d.]+$/.test(l)) || "0");
  return isNaN(d) ? 0 : d;
}

const parts = [...starts.entries()]
  .filter(([f]) => fs.existsSync(path.join(IN, f + ".flv")))
  .map(([file, start]) => ({ file, start, seconds: videoSeconds(file) }))
  .filter((p) => p.seconds > 0)
  .sort((a, b) => a.start - b.start);

if (!parts.length) {
  console.log("no screen share with a picture in this archive - screenshare.mp4 skipped");
  console.log("REPORT_NO_OUTPUT");
  process.exit(0);
}

const lecture = path.join(OUT, "lecture.mp3");
if (!fs.existsSync(lecture)) {
  console.error("lecture.mp3 not found - run first: node 2-build-audio.js");
  process.exit(1);
}

const out = path.join(OUT, "screenshare.mp4");
const cmd = [FFMPEG, "-hide_banner", "-y"];

// video input, delayed to its place in the session, on a black background
for (const p of parts) {
  cmd.push("-i", path.join(IN, p.file + ".flv"));
}
cmd.push("-ss", (parts[0].start / 1000).toFixed(3), "-i", lecture);

const filters = parts.map((p, n) => {
  const delay = ((p.start - parts[0].start) / 1000).toFixed(3);
  return `[${n}:v]scale=960:-2,fps=15,tpad=start_duration=${delay}:color=black[v${n}]`;
});
const chain = parts.map((_, n) => `[v${n}]`).join("") + `concat=n=${parts.length}:v=1:a=0[vout]`;
filters.push(chain);

cmd.push(
  "-filter_complex", filters.join(";"),
  "-map", "[vout]",
  "-map", `${parts.length}:a`,
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
  "-c:a", "aac", "-b:a", "128k",
  "-shortest", out
);

for (const p of parts) console.log(`screen share: ${p.file}.flv, ${p.seconds.toFixed(1)}s, starts at ${(p.start / 1000).toFixed(1)}s`);

const offset = parts[0].start / 1000;
const videoDuration = parts.reduce((total, part) => total + part.seconds + part.start / 1000 - offset, 0);
const durationProbe = spawnSync(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", lecture], { encoding: "utf8" });
const audioSeconds = Number((durationProbe.stdout || "").trim());
const expectedSeconds = Number.isFinite(audioSeconds) && audioSeconds > offset
  ? Math.min(videoDuration, audioSeconds - offset)
  : 0;
encodeWithProgress(cmd, expectedSeconds).then((r) => {
  if (r.status !== 0) {
    console.error("ffmpeg failed for screenshare.mp4");
    console.error(withoutLocalPaths((r.stderr || "").split("\n").slice(-8).join("\n")));
    process.exit(r.status === null ? 1 : r.status);
  }
  console.log("wrote screenshare.mp4", (fs.statSync(out).size / 1048576).toFixed(1) + " MB");
}).catch((error) => {
  console.error(withoutLocalPaths(error.message));
  process.exitCode = 1;
});
