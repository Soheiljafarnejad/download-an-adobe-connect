// Step 01: list every stream of an Adobe Connect archive with its start time in the session.
// Reads ../input/mainstream.xml. Only prints a report, it writes no file.
//
// Usage (run inside the scripts folder): node 1-parse-streams.js

const fs = require("fs");
const path = require("path");

const { IN } = require("./lib/session");

const xml = fs.readFileSync(path.join(IN, "mainstream.xml"), "utf8");

const re =
  /<startTime><!\[CDATA\[(\d+)\]\]><\/startTime>\s*<streamId><!\[CDATA\[([^\]]*)\]\]><\/streamId>\s*<streamName><!\[CDATA\[([^\]]*)\]\]><\/streamName>\s*<streamPublisherID><!\[CDATA\[(\d+)\]\]><\/streamPublisherID>\s*<streamType><!\[CDATA\[([^\]]*)\]\]><\/streamType>/g;

const map = new Map();
let m;
while ((m = re.exec(xml))) {
  const [, startTime, , streamName, pub, type] = m;
  const file = streamName.replace(/^\//, "");
  if (!map.has(file)) map.set(file, { file, startTime: +startTime, publisher: +pub, type, count: 1 });
  else map.get(file).count++;
}

const rows = [...map.values()].sort((a, b) => a.startTime - b.startTime);
for (const r of rows) {
  console.log([(r.startTime / 1000).toFixed(1) + "s", r.type, "pub=" + r.publisher, r.file].join("\t"));
}
console.error("total streams:", rows.length);
