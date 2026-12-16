// Shared helper for every step.
// Finds the session date and the start time inside ../input/mainstream.xml and returns the
// output folder for it, for example: ../output/دوشنبه، 23 آذر 1405/08-13 (00-33-17)
//
// The server writes the date in English: "Mon Dec 14 08:46:24 2026".
// We convert it to the Persian calendar with local code, no library.
//
// One class day can be recorded more than one time. Every recording then gets its own
// sub folder with the start time of the recording: 08-13, 09-40, ...
// The start time comes from the archive itself, so a folder never moves.

const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const INPUT_ROOT = path.join(HERE, "..", "..", "input");
const BATCH_INPUT = path.join(INPUT_ROOT, "batch");
const IN = process.env.ADOBE_BATCH_INPUT || INPUT_ROOT;

function inputEntries() {
  if (!fs.existsSync(IN)) return [];
  return fs.readdirSync(IN).filter((name) => IN !== INPUT_ROOT || name.toLowerCase() !== "batch");
}
const OUT_ROOT = path.join(HERE, "..", "..", "output");

const MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ---------- ffmpeg and ffprobe ----------
// Use the packaged executables for the current platform.
function packagedBinary(packageName) {
  let binary;
  try {
    binary = require(packageName).path;
  } catch (error) {
    throw new Error(`Could not load ${packageName}. Run npm ci.`, { cause: error });
  }
  if (!binary || !fs.existsSync(binary)) {
    throw new Error(`No executable from ${packageName} for ${process.platform}/${process.arch}. Run npm ci on a supported platform.`);
  }
  return binary;
}

function ffmpegPath() {
  return packagedBinary("ffmpeg-static");
}

function ffprobePath() {
  return packagedBinary("ffprobe-static");
}

function persianDigits(s) {
  return String(s).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]);
}

// Gregorian -> Jalali
function toJalali(gy, gm, gd) {
  const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let jy = gy <= 1600 ? 0 : 979;
  gy -= gy <= 1600 ? 621 : 1600;
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    365 * gy +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400) -
    80 +
    gd +
    g_d_m[gm - 1];
  jy += 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return { jy, jm, jd };
}

// The English date of the archive. Empty string if the file or the date is missing.
function serverDate() {
  const main = path.join(IN, "mainstream.xml");
  if (!fs.existsSync(main)) return "";
  const xml = fs.readFileSync(main, "utf8");
  const m = xml.match(/\b[A-Z][a-z]{2} [A-Z][a-z]{2} +\d+ \d{2}:\d{2}:\d{2} \d{4}\b/);
  return m ? m[0] : "";
}

function parts(dateStr) {
  const m = (dateStr || "").match(/^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/);
  if (!m) return null;
  const gy = +m[5];
  const gm = MONTH_NAMES.indexOf(m[2]) + 1;
  const gd = +m[3];
  if (!gm) return null;
  const j = toJalali(gy, gm, gd);
  const day = new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay();
  return { ...j, day, time: m[4] };
}

// "Mon Dec 14 08:13:02 2026" -> "دوشنبه، 23 آذر 1405"   (date folder)
function folderName(dateStr) {
  const p = parts(dateStr);
  if (!p) return "";
  return `${WEEKDAYS[p.day]}، ${p.jd} ${MONTHS[p.jm - 1]} ${p.jy}`;
}

// "Mon Dec 14 08:13:02 2026" -> "دوشنبه ۲۳ آذر ۱۴۰۵  (08:13:02)"   (for printing)
function dateText(dateStr) {
  const p = parts(dateStr);
  if (!p) return "";
  return `${WEEKDAYS[p.day]} ${persianDigits(p.jd)} ${MONTHS[p.jm - 1]} ${persianDigits(p.jy)}  (${p.time})`;
}

function startTime() {
  const p = parts(serverDate());
  return p ? p.time : "";
}

// "01-22-04" for 4924 seconds
function durText(sec) {
  const s = Math.round(sec || 0);
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return [h, mm, s % 60].map((x) => String(x).padStart(2, "0")).join("-");
}

// length of the recording, in seconds, from ../input/mainstream.xml
function durationSeconds() {
  const main = path.join(IN, "mainstream.xml");
  if (!fs.existsSync(main)) return 0;
  const d = fs.readFileSync(main, "utf8").match(/<Number><!\[CDATA\[([\d.]+)\]\]><\/Number>/);
  return d ? Math.round(+d[1]) : 0;
}

// "08-13 (00-33-17)" for a recording that starts at 08:13:02 and lasts 33:17
function partName(start, sec) {
  const t = (start || "").slice(0, 5).replace(":", "-");
  if (!t) return "بدون-ساعت";
  const d = sec ? durText(sec) : "";
  return d ? `${t} (${d})` : t;
}

// ../output/<date>/<start time>. Falls back to ../output when the date is unknown.
function sessionDir() {
  const folder = folderName(serverDate());
  if (!folder) return OUT_ROOT;
  return path.join(OUT_ROOT, folder, partName(startTime(), durationSeconds()));
}

module.exports = {
  BATCH_INPUT,
  inputEntries,
  IN,
  OUT_ROOT,
  serverDate,
  startTime,
  folderName,
  dateText,
  partName,
  durText,
  durationSeconds,
  sessionDir,
  ffmpegPath,
  ffprobePath,
  toJalali,
  persianDigits,
};
