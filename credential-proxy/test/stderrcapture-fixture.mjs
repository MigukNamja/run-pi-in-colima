export function captureStderr() {
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s) => (chunks.push(String(s)), true);
  return { restore: () => (process.stderr.write = orig), text: () => chunks.join("") };
}