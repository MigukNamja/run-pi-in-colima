export function applyEnvExtra(extra) {
  const saved = {};
  for (const [key, value] of Object.entries(extra)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return saved;
}
