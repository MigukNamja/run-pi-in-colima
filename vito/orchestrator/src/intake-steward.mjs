import { readFileSync } from "node:fs";

const HOST_HEADER = "x-vito-host-token";

export function stewardClient({ baseUrl, hostTokenFile, fetchFn = fetch }) {
  const hostToken = () => readFileSync(hostTokenFile, "utf8").trim();
  const call = async (path, init = {}, extra = {}) => {
    const res = await fetchFn(baseUrl + path, { ...init, headers: { [HOST_HEADER]: hostToken(), ...extra } });
    if (!res.ok) throw new Error(`steward ${init.method ?? "GET"} ${path} answered ${res.status}: ${await res.text()}`);
    return res.json();
  };
  return {
    listRuns: () => call("/api/vito/runs"),
    async startRun(body) {
      const { token } = await call("/api/vito/token");
      return call("/api/vito/runs", { method: "POST", body: JSON.stringify(body) }, { "content-type": "application/json", "x-vito-token": token });
    },
  };
}
