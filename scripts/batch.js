const { withoutLocalPaths } = require("./lib/log");

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { BATCH_INPUT } = require("./lib/session");

function startBatch() {
  const file = path.join(__dirname, "..", "links.txt");
  const links = [...new Set(
    fs.readFileSync(file, "utf8").match(/https?:\/\/[^\s<>"`\])]+/gi) || []
  )];
  if (!links.length) throw new Error("Add at least one HTTP(S) recording link to links.txt in the project root.");

  fs.mkdirSync(path.dirname(BATCH_INPUT), { recursive: true });
  if (fs.existsSync(BATCH_INPUT)) {
    if (fs.realpathSync(BATCH_INPUT) !== BATCH_INPUT) {
      throw new Error("The batch folder must be a regular directory inside input.");
    }
    fs.rmSync(BATCH_INPUT, { recursive: true });
  }
  fs.mkdirSync(BATCH_INPUT);
  return links.map((link, index) => {
    const number = index + 1;
    const directory = path.join(BATCH_INPUT, String(number));
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "recording-url.txt"), link, "utf8");
    return number;
  });
}

function pendingRecordings() {
  if (!fs.existsSync(BATCH_INPUT)) return [];
  return fs.readdirSync(BATCH_INPUT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name))
    .map((entry) => Number(entry.name))
    .sort((a, b) => a - b);
}

function runRecording(number, retry) {
  const directory = path.join(BATCH_INPUT, String(number));
  const input = path.join(directory, "archive");
  const link = fs.readFileSync(path.join(directory, "recording-url.txt"), "utf8");
  const args = [path.join(__dirname, "run.js"), "--recording-url", link];
  if (retry && fs.existsSync(path.join(input, "mainstream.xml"))) {
    args.push("--skip-download");
  }

  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, ADOBE_BATCH_INPUT: input },
    });
    child.on("error", (error) => console.error(withoutLocalPaths(error.message)));
    child.on("close", resolve);
  });
}

async function main() {
  const retry = process.argv.includes("--skip-download");
  const recordings = retry ? pendingRecordings() : startBatch();
  if (!recordings.length) {
    console.log("No pending batch recordings.");
    return;
  }

  const failures = [];
  for (const [index, number] of recordings.entries()) {
    console.log(`\nRecording ${number} (${index + 1}/${recordings.length})`);
    try {
      if (await runRecording(number, retry) !== 0) {
        failures.push(number);
        continue;
      }
      const directory = path.join(BATCH_INPUT, String(number));
      if (fs.realpathSync(directory) !== directory) throw new Error("Unexpected batch recording path.");
      fs.rmSync(directory, { recursive: true });
    } catch (error) {
      console.error(withoutLocalPaths(error.message));
      failures.push(number);
    }
  }

  console.log(`\nBatch finished. Successful: ${recordings.length - failures.length}. Failed or incomplete: ${failures.length}.`);
  if (failures.length) {
    console.log(`Failed or incomplete recording numbers: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(withoutLocalPaths(error.message));
  process.exitCode = 1;
});
