// The bridge from the project desk to the coin rite (../rite). The desk can start a rite and read how
// it went. It cannot press the red stone: only the rite's console writes an approval, and only for a person.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DATA_DIR, DESK_DIR } from "./store.mjs";

export const RITE_DIR = path.resolve(DESK_DIR, "..", "rite");
const RUNS = path.join(RITE_DIR, "runs");
const CONSOLE_URL = `http://127.0.0.1:${Number(process.env.RITE_PORT || 4788)}`;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;
const REQUEST = path.join(DATA_DIR, "rite-request.json");
const DESK_RITE = path.join(DATA_DIR, "rite-of-this-desk.json");

const TAKE = path.join(DATA_DIR, "take.json");

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
// When the current take of the demo began (0: never reset). Rites from before it are not shown.
const takeStartedAt = () => Date.parse(readJson(TAKE)?.at ?? "") || 0;

// Ends a process and everything it started (on Windows a plain kill leaves the children running).
export function stopTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else process.kill(pid);
    return true;
  } catch { return false; }
}

// A new take: a rite that is still running is stopped, a rite that was asked for is dropped, and
// the coin board forgets every earlier rite. The run folders stay on disk; nothing on chain changes.
export function resetRite(by) {
  const cur = readJson(path.join(RUNS, "current.json"));
  const stopped = Boolean(cur && pidAlive(cur.pid)) && stopTree(cur.pid);
  fs.rmSync(REQUEST, { force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(TAKE, JSON.stringify({ at: new Date().toISOString(), by: String(by ?? "") }, null, 2));
  return { stopped };
}

function newRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

// The rite this desk asked for, as a few plain facts. null when it never asked for one.
// A rite somebody started by hand at the console is not the client's coin and is not read here.
export function latestRite() {
  const mine = readJson(DESK_RITE);
  if (!mine || !RUN_ID.test(String(mine.runId))) return null;
  if (takeStartedAt() && !(Date.parse(mine.at ?? "") > takeStartedAt())) return null; // an earlier take's rite
  const best = readJson(path.join(RUNS, mine.runId, "state.json"));
  if (!best) return fs.existsSync(REQUEST) ? { runId: mine.runId, offerId: mine.offerId ?? null, idea: mine.idea, live: true, status: "starting", name: null, ticker: null, coin: null, solscan: null, stamped: false, page: null, console: `${CONSOLE_URL}/?run=${mine.runId}` } : null;
  const cur = readJson(path.join(RUNS, "current.json"));
  const live = Boolean(cur && cur.runId === best.runId && pidAlive(cur.pid));
  return {
    runId: best.runId,
    offerId: mine.offerId ?? null,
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

// Which approved offer the next coin belongs to. Every coin is made for one approved offer, and an
// offer gets one coin: an offer approved after the last coin's offer is still owed its coin.
//   offers: the board's offers; last: latestRite() or null.
export function coinPlan(offers, last) {
  const approved = offers.filter((o) => o.status === "approved").sort((a, b) => a.id - b.id);
  const owed = approved.filter((o) => o.id > (last?.offerId ?? 0));
  if (owed.length) return { owed: owed[0], retry: null };
  // Nothing new is owed. The last rite may be tried again if it ended without a coin.
  const lastOffer = approved.find((o) => o.id === last?.offerId) ?? null;
  const retry = last && !last.coin && !last.live && lastOffer ? lastOffer : null;
  return { owed: null, retry };
}

export function riteRunning() {
  const cur = readJson(path.join(RUNS, "current.json"));
  return Boolean(cur && pidAlive(cur.pid)) || fs.existsSync(REQUEST);
}

// An agent's tool does not start the rite itself. Measured on 18 Dec: Grok ends every process its
// tool server started when the agent's round ends, so a rite started from the tool died after six
// seconds. The tool leaves a request; the desk's own loop (sync.mjs), which keeps running, starts it.
export function requestRite(idea, who, offerId = null) {
  const runId = newRunId();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const req = { runId, offerId, idea, who, at: new Date().toISOString() };
  fs.writeFileSync(DESK_RITE, JSON.stringify(req, null, 2));
  fs.writeFileSync(REQUEST, JSON.stringify(req, null, 2));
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

// ---------- the coin in the room ----------
// The newest rite (asked for by the desk, or started by hand at the console a moment ago), as the
// room shows it: which of the five stones are lit, the coin's name, and the ask at the red stone.
export function riteView() {
  let best = null, bestAt = -Infinity;
  let names = [];
  try { names = fs.readdirSync(RUNS); } catch { return null; }
  for (const name of names) {
    if (!RUN_ID.test(name)) continue;
    const state = readJson(path.join(RUNS, name, "state.json"));
    const at = Date.parse(state?.startedAt ?? "");
    if (state && Number.isFinite(at) && at >= bestAt && at > takeStartedAt()) { best = state; bestAt = at; }
  }
  if (!best) return null;
  const cur = readJson(path.join(RUNS, "current.json"));
  const live = Boolean(cur && cur.runId === best.runId && pidAlive(cur.pid));
  // A rite somebody started by hand belongs on the project's board only while it is news: once it
  // has been over for a quarter of an hour the board is the project's own again.
  const own = readJson(DESK_RITE)?.runId === best.runId;
  if (!own && !live && Date.now() - bestAt > 15 * 60_000) return null;
  const approval = readJson(path.join(RUNS, best.runId, "approval.json"));
  const lit = (tool) => (best.events ?? []).some((e) => e.tool === tool && e.ok && !e.waiting);
  const waiting = live && approval?.status === "waiting" && Date.now() < Date.parse(approval.expiresAt);
  return {
    runId: best.runId,
    idea: best.idea ?? "",
    live,
    status: live ? (best.status || "running") : (best.done ? best.status : "stopped"),
    stones: { picture: lit("picture"), lore: lit("lore"), page: lit("page"), sign: Boolean(best.coin), minted: Boolean(best.minted) },
    name: best.lore?.name ?? null,
    ticker: best.lore?.ticker ?? null,
    pitch: best.lore?.pitch ?? null,
    waiting: waiting
      ? { askedAt: approval.askedAt, expiresAt: approval.expiresAt, costSol: approval.costSol, createSol: approval.createSol, firstBuySol: approval.firstBuySol }
      : null,
    // The project's own rite ran out of time (or stopped) before a coin existed: a person may ask again.
    retry: own && !live && !best.coin && (best.status === "expired" || !best.done),
    unit: best.coin?.unit ?? approval?.unit ?? "SOL",
    chain: best.coin?.chain ?? approval?.chain ?? null,
    minting: live && approval?.status === "minting",
    coin: best.coin?.mint ?? null,
    costSol: best.coin?.costSol ?? null,
  };
}

// A person stood on the "ask again" stone: the project's rite ran out of time before anybody came to
// the red stone. The same idea goes through the same rite once more, and the spend is asked for again.
export function askRiteAgain(runId, by) {
  const mine = readJson(DESK_RITE);
  if (!mine || mine.runId !== runId || typeof mine.idea !== "string") throw new Error("that is not the project's rite");
  if (riteRunning()) throw new Error("a coin rite is already running");
  const state = readJson(path.join(RUNS, runId, "state.json"));
  if (state?.coin) throw new Error("the coin already exists");
  if (state && state.status === "refused") throw new Error("a person refused this spend; it is not asked again from the room");
  return requestRite(mine.idea, `${by}, asking again`, mine.offerId ?? null);
}

// A person stood on the red stone in the room. This writes the same approval the rite's console
// writes, with the same checks: the rite must be running, the ask must be the one the person saw,
// and it must not have run out. sync.mjs calls this only for the host's own body; no agent tool does.
export function decideRite(runId, askedAt, decision, by) {
  if (!RUN_ID.test(String(runId))) throw new Error("bad run id");
  if (decision !== "approved" && decision !== "refused") throw new Error("the decision must be approved or refused");
  const cur = readJson(path.join(RUNS, "current.json"));
  if (!cur || cur.runId !== runId || !pidAlive(cur.pid)) throw new Error("that rite is not running");
  const file = path.join(RUNS, runId, "approval.json");
  const approval = readJson(file);
  if (!approval || approval.status !== "waiting") throw new Error("nothing is waiting for approval");
  if (approval.askedAt !== askedAt) throw new Error("the ask changed");
  if (Date.now() > Date.parse(approval.expiresAt)) throw new Error("too late, the ask ran out");
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...approval, status: decision, decidedAt: new Date().toISOString(), decidedBy: `the stone in the room (${by})` }, null, 2));
  fs.renameSync(tmp, file);
  return { runId, status: decision, costSol: approval.costSol };
}
