export async function withToken(base, headers = {}) {
  const res = await fetch(`${base}/api/vito/token`);
  const { token } = await res.json();
  return { "x-vito-token": token, ...headers };
}
