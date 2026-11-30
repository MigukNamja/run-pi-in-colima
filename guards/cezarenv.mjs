export function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("CEZAR_")) env[k] = v;
  return { ...env, ...extra };
}
