// The bridge from the project desk to the coin rite (../rite). The desk can start a rite and read how
// it went. It cannot press the red stone: only the rite's console writes an approval, and only for a person.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { DATA_DIR, DESK_DIR } from "./store.mjs";

export const RITE_DIR = path.resolve(DESK_DIR, "..", "rite");
const RUNS = path.join(RITE_DIR, "runs");
const CONSOLE_URL = `http://127.0.0.1:${Number(process.env.RITE_PORT || 4788)}`;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function newRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

// The newest rite by its start time, as a few plain facts. null when there never was one.
export function latestRite() {
  let best = null, bestAt = -Infinity;
  let names = [];
  try { names = fs.readdirSync(RUNS); } catch { return null; }
  for (const name of names) {
    if (!RUN_ID.test(name)) continue;
    const state = readJson(path.join(RUNS, name, "state.json"));
    const at = Date.parse(state?.startedAt ?? "");
    if (state && Number.isFinite(at) && at >= bestAt) { best = state; bestAt = at; }
  }
  if (!best) return null;
  const cur = readJson(path.join(RUNS, "current.json"));
  const live = Boolean(cur && cur.runId === best.runId && pidAlive(cur.pid));
  return {
    runId: best.runId,
    idea: best.idea,
    live,
    status: live ? best.status : (best.done ? best.status : "stopped"),
    name: best.lore?.name ?? null,
    ticker: best.lore?.ticker ?? null,
    coin: best.coin?.mint ?? null,
    solscan: best.coin?.solscan ?? null,
    stamped: Boolean(best.minted),
    page: best.page ? `${CONSOLE_URL}/runs/${best.runId}/index.html` : null,
    console: `${CONSOLE_URL}/?run=${best.runId}`,
  };
}

const REQUEST = path.join(DATA_DIR, "rite-request.json");

export function riteRunning() {
  const cur = readJson(path.join(RUNS, "current.json"));
  return Boolean(cur && pidAlive(cur.pid)) || fs.existsSync(REQUEST);
}

// An agent's tool does not start the rite itself. Measured on 18 Dec: Grok ends every process its
// tool server started when the agent's round ends, so a rite started from the tool died after six
// seconds. The tool leaves a request; the desk's own loop (sync.mjs), which keeps running, starts it.
export function requestRite(idea, who) {
  const runId = newRunId();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(REQUEST, JSON.stringify({ runId, idea, who, at: new Date().toISOString() }, null, 2));
  return { runId, console: `${CONSOLE_URL}/?run=${runId}` };
}

// Called by sync.mjs on every turn of its loop. Starts the requested rite, once.
export function serveRiteRequest(log = () => {}) {
  const req = readJson(REQUEST);
  if (!req) return null;
  try { fs.unlinkSync(REQUEST); } catch {}
  if (!RUN_ID.test(String(req.runId)) || typeof req.idea !== "string") return null;
  const cur = readJson(path.join(RUNS, "current.json"));
  if (cur && pidAlive(cur.pid)) { log("a coin rite was asked for, but one is already running"); return null; }
  const child = spawn(process.execPath, [path.join(RITE_DIR, "rite.mjs"), "--run", req.runId, "--", req.idea], {
    cwd: RITE_DIR, shell: false, windowsHide: true, stdio: "ignore",
  });
  child.on("error", (e) => log(`the coin rite could not start: ${e.message}`));
  child.unref();
  log(`coin rite ${req.runId} started for ${req.who || "an agent"}: watch and approve at ${CONSOLE_URL}/?run=${req.runId}`);
  return req.runId;
}
