function withoutLocalPaths(message) {
  return String(message).split(/\r?\n/).map((line) => {
    const localText = line.replace(/https?:\/\/[^\s<>"']+/gi, "");
    if (/[a-z]:[\\/]|\\\\|(?:^|[\s"'(=])\/(?!\/)/i.test(localText)) {
      return "Details omitted because they contain a local path.";
    }
    return line;
  }).join("\n");
}

module.exports = { withoutLocalPaths };
