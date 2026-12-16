const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { OUT_ROOT } = require("./lib/session");

async function main() {
  const file = process.argv[2];
  if (!file || !/\.(txt|md)$/i.test(file)) {
    throw new Error('Usage: npm run batch -- "links.txt" (or "links.md")');
  }

  const links = [...new Set(
    fs.readFileSync(file, "utf8").match(/https?:\/\/[^\s<>"`\])]+/gi) || []
  )];
  if (!links.length) throw new Error("No HTTP(S) links found in the file.");

  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const batchDir = fs.mkdtempSync(path.join(OUT_ROOT, "batch-"));
  const failures = [];
  for (const [index, link] of links.entries()) {
    const number = index + 1;
    const input = path.join(batchDir, String(number));
    console.log(`\nRecording ${number}/${links.length}`);

    const status = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(__dirname, "run.js"), "--recording-url", link], {
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...process.env, ADOBE_BATCH_INPUT: input },
      });
      child.on("error", (error) => console.error(error.message));
      child.on("close", resolve);
    });
    if (status !== 0) failures.push(number);
    if (fs.existsSync(input) && fs.readdirSync(input).length === 0) fs.rmdirSync(input);
  }

  console.log(`\nBatch finished. Successful: ${links.length - failures.length}. Failed or incomplete: ${failures.length}.`);
  if (failures.length) {
    console.log(`Failed or incomplete recording numbers: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
  if (fs.readdirSync(batchDir).length) console.log(`Retained inputs and reports: ${batchDir}`);
  else fs.rmdirSync(batchDir);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
