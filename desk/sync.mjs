#!/usr/bin/env node
// Keeps the room in step with the project, and lets a person decide an offer by standing on a stone.
//   node sync.mjs --world <worldId> [--origin x,y,z] [--layout file.json] [--once] [--auto] [--agent Grok]
//   node sync.mjs --world <worldId> --layout file.json --only coin --mirror
//   a layout entry "take" puts a NEW TAKE stone on the floor (see "a new take" below)
//     a second room that shows only some boards. --mirror: it draws and reads its stones, and leaves
//     waking the agent and starting the coin rite to the main desk.
//   DESK_REPO=owner/name   the project's repository (empty: the local file, for rehearsals)
//   DESK_HOST=Name         who is written down as the person that approved
//
// What it does, every few seconds:
//   1. reads the project (tasks, client messages, offers) and redraws only the boards that changed;
//   2. while an offer waits, reads where the host stands. Three seconds on the green stone approves
//      that offer (on GitHub: the pull request is merged), three on the red stone refuses it.
// Only a person's body can do that: agents have no tool that approves, and their bodies are not read.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { boards, inWorld, offerOnTheStones, RITE_APPROVE, RITE_REFUSE, SCALE, STONE_APPROVE, STONE_REFUSE, STONE_RADIUS, wallLayout } from "./board.mjs";
import { oasisClient } from "./oasis.mjs";
import { spawn } from "node:child_process";
import { askRiteAgain, decideRite, latestRite, resetRite, riteView, serveRiteRequest, stopTree } from "./coin.mjs";
import { DATA_DIR, DESK_DIR, openStore } from "./store.mjs";

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const WORLD = opt("--world") || process.env.DESK_WORLD || "";
const ORIGIN = (opt("--origin") || process.env.DESK_ORIGIN || "0,0,-9").split(",").map(Number);
const ONCE = argv.includes("--once");
const HOST_NAME = process.env.DESK_HOST || "the host";
const DWELL_MS = 3000;
const SCENE_PREFIX = "Deal room: ";

if (!/^[A-Za-z0-9_-]{3,80}$/.test(WORLD)) { console.error("error: give the world: node sync.mjs --world <worldId>"); process.exit(1); }
if (ORIGIN.length !== 3 || ORIGIN.some((n) => !Number.isFinite(n))) { console.error("error: --origin must be x,y,z"); process.exit(1); }

// Where each board stands. Without --layout the four share one wall at --origin. A layout file names
// a spot for any of them: { "messages": { "at": [x, y, z], "turn": 90 }, ... } (turn in degrees, 0 faces +z).
const LAYOUT = wallLayout(ORIGIN);
if (opt("--layout")) {
  let given;
  try { given = JSON.parse(fs.readFileSync(opt("--layout"), "utf8")); } catch (e) { console.error(`error: cannot read the layout: ${e.message}`); process.exit(1); }
  for (const [key, spot] of Object.entries(given)) {
    const ok = (LAYOUT[key] || key === "company" || key === "take") && Array.isArray(spot?.at) && spot.at.length === 3 && spot.at.every(Number.isFinite) && Number.isFinite(spot.turn ?? 0);
    if (!ok) { console.error(`error: layout entry "${key}" must be one of messages, tasks, offers, coin, company, take with { "at": [x, y, z], "turn": degrees }`); process.exit(1); }
    LAYOUT[key] = { at: spot.at, turn: spot.turn ?? 0 };
  }
}

// --only coin,offers : this room shows just these boards (and has just their stones).
if (opt("--only")) {
  const keep = new Set(opt("--only").split(",").map((k) => k.trim()));
  for (const key of Object.keys(LAYOUT)) if (!keep.has(key)) delete LAYOUT[key];
  if (!Object.keys(LAYOUT).length) { console.error("error: --only names no board this desk has"); process.exit(1); }
}
const MIRROR = argv.includes("--mirror");
// A room without the project's three boards has no need to read the project at all.
const READS_PROJECT = Boolean(LAYOUT.messages || LAYOUT.tasks || LAYOUT.offers);
const NO_PROJECT = { source: "none", tasks: [], messages: [], offers: [] };

const store = openStore();
const oasis = oasisClient();
const memoFile = path.join(DATA_DIR, `world-${WORLD}.json`);
const memo = (() => { try { return JSON.parse(fs.readFileSync(memoFile, "utf8")); } catch { return { scenes: {} }; } })();
const saveMemo = () => { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(memoFile, JSON.stringify(memo, null, 2)); };
const log = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every board that arrives in the room plays the Oasis' arrival effect and its sound. The hours on
// "who worked" change every minute, so that board is drawn again only every COMPANY_EVERY_MS, or
// at once when a new name appears on it.
const COMPANY_EVERY_MS = Math.max(1, Number(process.env.DESK_COMPANY_EVERY_MIN) || 10) * 60_000;
const whoIsOnIt = () => JSON.stringify([(company?.leaderboard ?? []).map((p) => p.user), (company?.agents ?? []).map((a) => [a.name, a.owner])]);

async function draw(state, rite) {
  let changed = 0;
  for (const b of boards(state, rite, LAYOUT, company, takeView())) {
    const hash = crypto.createHash("sha1").update(JSON.stringify([b.position, b.objects])).digest("hex");
    const had = memo.scenes[b.key];
    if (had && had.hash === hash) continue;
    const who = b.key === "company" ? whoIsOnIt() : undefined;
    if (b.key === "company" && had && had.who === who && Date.now() - (had.at ?? 0) < COMPANY_EVERY_MS) continue;
    const made = await oasis.call("self_craft_scene", {
      worldId: WORLD, name: b.name, objects: b.objects,
      position: b.position,
    });
    memo.scenes[b.key] = { id: made.id, hash, at: Date.now(), who };
    saveMemo();
    // The new board is up before the old one goes, so the room never shows a hole.
    if (had?.id) { try { await oasis.call("remove_object", { worldId: WORLD, objectId: had.id }); } catch {} }
    changed++;
  }
  return changed;
}

// Boards left by an earlier run of the desk (for example after its memo file was deleted).
async function sweepStrays() {
  const state = await oasis.call("get_world_state", { worldId: WORLD });
  const mine = new Set(Object.values(memo.scenes).map((s) => s.id));
  for (const s of state.craftedScenes ?? []) {
    if (typeof s.name === "string" && s.name.startsWith(SCENE_PREFIX) && !mine.has(s.id)) {
      try { await oasis.call("remove_object", { worldId: WORLD, objectId: s.id }); log(`removed an old board (${s.id})`); } catch {}
    }
  }
  // And boards the memo remembers that are gone from the world must be drawn again.
  const present = new Set((state.craftedScenes ?? []).map((s) => s.id));
  for (const [key, s] of Object.entries(memo.scenes)) if (!present.has(s.id)) delete memo.scenes[key];
  saveMemo();
}

// ---------- who worked ----------
// The Oasis counts every person's and every agent's hours. The desk only reads them (names and
// numbers) and draws them, so a guest in the room sees them too.
const COMPANY_URL = process.env.DESK_COMPANY_URL || "http://127.0.0.1:4516/api/village/company";
let company = null, companyRead = 0;
async function readCompany() {
  if (!LAYOUT.company || Date.now() - companyRead < 15_000) return;
  companyRead = Date.now();
  try {
    const res = await fetch(COMPANY_URL, { signal: AbortSignal.timeout(4000), headers: { accept: "application/json" } });
    if (!res.ok) return;
    const data = await res.json();
    const board = data?.board ?? data;
    if (Array.isArray(board?.leaderboard) || Array.isArray(board?.agents)) company = { leaderboard: board.leaderboard ?? [], agents: board.agents ?? [] };
  } catch { /* the Oasis is restarting or has no such page yet: keep what was drawn */ }
}

// ---------- the stones ----------
// Every stone a person can stand on right now: two for the offer that waits, two for the coin's spend.
const at = (key, s) => inWorld(LAYOUT[key], s);
const R = STONE_RADIUS * SCALE;
function stones(state, rite) {
  const list = [];
  const offer = LAYOUT.offers ? offerOnTheStones(state) : null;
  if (offer) {
    const subject = `offer #${offer.id}`;
    list.push({ subject, name: "approve", pos: at("offers", STONE_APPROVE), radius: R, act: () => store.decideOffer(offer.id, "approved", HOST_NAME) });
    list.push({ subject, name: "refuse", pos: at("offers", STONE_REFUSE), radius: R, act: () => store.decideOffer(offer.id, "refused", HOST_NAME) });
  }
  // The NEW TAKE stone sleeps for two minutes after a take: whoever lingers on it, or walks back over
  // it while the client's message arrives, must not wipe the take that just began.
  if (LAYOUT.take && !MIRROR && Date.now() - lastTakeAt > TAKE_REST_MS) {
    list.push({ subject: "a new take", name: "take", pos: [LAYOUT.take.at[0], LAYOUT.take.at[2]], radius: R, act: () => newTake(`${HOST_NAME}, standing on the stone`, TAKE_CLIENT_AFTER_S) });
  }
  if (!LAYOUT.coin) return list;
  if (rite?.waiting) {
    const subject = `the spend of rite ${rite.runId} asked at ${rite.waiting.askedAt}`;
    list.push({ subject, name: "approve", pos: at("coin", RITE_APPROVE), radius: R, act: () => decideRite(rite.runId, rite.waiting.askedAt, "approved", HOST_NAME) });
    list.push({ subject, name: "refuse", pos: at("coin", RITE_REFUSE), radius: R * 0.6, act: () => decideRite(rite.runId, rite.waiting.askedAt, "refused", HOST_NAME) });
  }
  if (rite?.retry) {
    list.push({ subject: `the rite ${rite.runId} that ran out of time`, name: "again", pos: at("coin", RITE_APPROVE), radius: R, act: () => askRiteAgain(rite.runId, HOST_NAME) });
  }
  return list;
}

async function hostPosition() {
  const info = await oasis.call("get_world_info", {});
  if (info.worldId !== WORLD) return null; // the host is looking at another world
  const state = await oasis.call("get_world_state", { worldId: WORLD });
  const p = state.livePlayerAvatar?.position;
  const seen = Date.parse(state.livePlayerUpdatedAt ?? "");
  if (!p || !Number.isFinite(seen) || Date.now() - seen > 8000) return null;
  return [p[0], p[2]];
}

const armed = new Set(); // subjects the host may decide: he was seen off every stone since they appeared
let standing = { key: null, since: 0 };

async function watchStones(state, rite) {
  const list = stones(state, rite);
  const subjects = new Set(list.map((s) => s.subject));
  for (const s of [...armed]) if (!subjects.has(s)) armed.delete(s);
  if (!list.length) { standing = { key: null, since: 0 }; return false; }
  const p = await hostPosition();
  if (!p) { standing = { key: null, since: 0 }; return false; }
  const on = list.find((s) => Math.hypot(p[0] - s.pos[0], p[1] - s.pos[1]) <= s.radius);
  // A new ask can only be decided by someone who stepped onto the stone after it appeared.
  if (!on) { for (const s of subjects) armed.add(s); standing = { key: null, since: 0 }; return false; }
  if (!armed.has(on.subject)) return false;
  const key = `${on.subject}|${on.name}`;
  if (standing.key !== key) { standing = { key, since: Date.now() }; log(`the host stepped on "${on.name}" for ${on.subject}`); return false; }
  if (Date.now() - standing.since < DWELL_MS) return false;
  armed.delete(on.subject);
  standing = { key: null, since: 0 };
  // A person stood there: a dropped connection must not make them do it twice.
  try { await on.act(); }
  catch (e) { log(`${on.subject}: could not be done (${e.message}); trying once more`); await sleep(2000); await on.act(); }
  if (on.name !== "take") log(`${on.subject}: ${on.name === "approve" ? "approved" : on.name === "again" ? "asked again" : "refused"} by ${HOST_NAME}, standing on the stone`);
  return true;
}

// ---------- waking the agent ----------
// With --auto the desk starts a round of work by itself when there is something new for an agent:
// a client message nobody answered, or an offer a person just approved. One round at a time, and
// the same news never starts two rounds.
const AUTO = argv.includes("--auto");
const AGENT_NAME = opt("--agent") || process.env.DESK_AGENT || "Grok";
let round = null, handled = null;

function news(state) {
  const unanswered = state.messages.filter((m) => !m.answered).map((m) => `m${m.id}`);
  const approved = state.offers.filter((o) => o.status === "approved").map((o) => `o${o.id}`);
  const rite = latestRite();
  const coin = rite?.coin && rite.stamped ? [`c${rite.runId}`] : [];
  return [...unanswered, ...approved, ...coin].sort().join(",");
}

function maybeWakeAgent(state) {
  if (!AUTO || MIRROR || round) return;
  const now = news(state);
  if (handled === null) { handled = state.messages.some((m) => !m.answered) ? "" : now; } // first look: only open messages count as new
  const fresh = now.split(",").filter((k) => k && !handled.split(",").includes(k));
  if (!fresh.length) { handled = now; return; }
  handled = now;
  log(`news for the agent (${fresh.join(", ")}): starting a round by ${AGENT_NAME}`);
  round = spawn(process.execPath, [path.join(DESK_DIR, "agent.mjs"), "--name", AGENT_NAME], {
    cwd: DESK_DIR, env: process.env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let tail = "";
  round.stdout.on("data", (d) => { tail = (tail + d).slice(-600); });
  round.stderr.on("data", (d) => { tail = (tail + d).slice(-600); });
  round.on("error", (e) => { log(`the round could not start: ${e.message}`); round = null; });
  round.on("close", (code) => {
    log(`the round ended (exit ${code}): ${tail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" | ").slice(0, 300)}`);
    round = null;
  });
}

// ---------- a new take ----------
// For rehearsing the same story many times. A person asks for it (the stone in the room, or
// `node cli.mjs new-take`): the agent's round and a running coin rite are stopped, every card is put
// away on GitHub (label `archived`, nothing deleted), and a little later the client writes again.
const TAKE_REQUEST = path.join(DATA_DIR, "take-request.json");
const CLIENT_FILE = path.join(DESK_DIR, "demo-client.json");
const TAKE_CLIENT_AFTER_S = Math.max(0, Number(process.env.DESK_TAKE_CLIENT_AFTER_S ?? 30) || 0);
const TAKE_REST_MS = 120_000;
// What a take has pending is kept in a file, so a restart of the desk in the middle loses nothing.
const TAKE_STATE = path.join(DATA_DIR, "take-pending.json");
const pending = (() => { try { return JSON.parse(fs.readFileSync(TAKE_STATE, "utf8")); } catch { return {}; } })();
let clientAt = Number(pending.clientAt) || 0, lastTakeAt = Number(pending.lastTakeAt) || 0;
const savePending = () => { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(TAKE_STATE, JSON.stringify({ clientAt, lastTakeAt })); };
const takeView = () => (clientAt ? { clientIn: new Date(clientAt).toTimeString().slice(0, 8) }
  : Date.now() - lastTakeAt <= TAKE_REST_MS ? { resting: true } : null);

async function newTake(by, clientAfterS) {
  log(`new take asked by ${by}: putting the boards away`);
  if (round?.pid) stopTree(round.pid);
  const rite = resetRite(by);
  const { archived } = await store.archiveAll();
  handled = "";
  clientAt = Number.isFinite(clientAfterS) && clientAfterS >= 0 && fs.existsSync(CLIENT_FILE) ? Date.now() + clientAfterS * 1000 : 0;
  lastTakeAt = Date.now();
  savePending();
  log(`new take: ${archived} cards put away${rite.stopped ? ", a running coin rite stopped" : ""}${clientAt ? `; the client writes again in ${clientAfterS} s` : ""}`);
}

async function serveTake() {
  if (MIRROR || !READS_PROJECT) return false;
  let did = false;
  if (fs.existsSync(TAKE_REQUEST)) {
    let req = {};
    try { req = JSON.parse(fs.readFileSync(TAKE_REQUEST, "utf8")); } catch {}
    fs.rmSync(TAKE_REQUEST, { force: true });
    await newTake(String(req.by || "somebody at the command line"), req.clientAfterS === null ? NaN : Number(req.clientAfterS ?? TAKE_CLIENT_AFTER_S));
    did = true;
  }
  if (clientAt && Date.now() >= clientAt) {
    clientAt = 0;
    savePending();
    const m = JSON.parse(fs.readFileSync(CLIENT_FILE, "utf8"));
    const made = await store.addMessage(m);
    log(`the client wrote (message #${made.id}): ${m.title}`);
    did = true;
  }
  return did;
}

// ---------- the loop ----------
const READ_EVERY_MS = store.kind === "github" ? 10_000 : 2_000;

async function main() {
  log(`the desk mirrors ${store.kind === "github" ? `github.com/${store.repo}` : "the local file"} into world ${WORLD}: ${Object.keys(LAYOUT).join(", ")}${MIRROR ? " (mirror)" : ""}`);
  await sweepStrays();
  let state = null, lastRead = 0, lastSweep = Date.now();
  for (;;) {
    try {
      if (!state || Date.now() - lastRead >= READ_EVERY_MS) {
        state = READS_PROJECT ? await store.snapshot() : NO_PROJECT;
        lastRead = Date.now();
        const n = await draw(state, riteView());
        if (n) log(`redrew ${n} board${n > 1 ? "s" : ""}: ${state.messages.length} messages, ${state.tasks.length} tasks, ${state.offers.length} offers`);
        maybeWakeAgent(state);
      }
      if (ONCE) return;
      if (await serveTake()) lastRead = 0; // read and redraw at once
      if (!MIRROR) serveRiteRequest(log);
      // Others build in the same world. If a save of theirs dropped a board or brought back an old
      // copy, put it right within a minute.
      if (Date.now() - lastSweep > 45_000) {
        lastSweep = Date.now();
        const before = Object.keys(memo.scenes).length;
        await sweepStrays();
        if (Object.keys(memo.scenes).length < before) { log("a board was gone from the world: drawing it again"); await draw(state, riteView()); }
      }
      await readCompany();
      const rite = riteView();
      await draw(state, rite); // the coin's board follows the rite within a second
      if (await watchStones(state, rite)) lastRead = 0; // decided: read and redraw at once
    } catch (e) {
      log(`error: ${e.message}`);
      await sleep(3000);
    }
    await sleep(700);
  }
}
main();
