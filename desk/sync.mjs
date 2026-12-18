#!/usr/bin/env node
// Keeps the room in step with the project, and lets a person decide an offer by standing on a stone.
//   node sync.mjs --world <worldId> [--origin x,y,z] [--once] [--auto] [--agent Grok]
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
import { boards, offerOnTheStones, STONE_APPROVE, STONE_REFUSE, STONE_RADIUS, SPACING } from "./board.mjs";
import { oasisClient } from "./oasis.mjs";
import { spawn } from "node:child_process";
import { latestRite, serveRiteRequest } from "./coin.mjs";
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

const store = openStore();
const oasis = oasisClient();
const memoFile = path.join(DATA_DIR, `world-${WORLD}.json`);
const memo = (() => { try { return JSON.parse(fs.readFileSync(memoFile, "utf8")); } catch { return { scenes: {} }; } })();
const saveMemo = () => { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(memoFile, JSON.stringify(memo, null, 2)); };
const log = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function draw(state) {
  let changed = 0;
  for (const b of boards(state)) {
    const hash = crypto.createHash("sha1").update(JSON.stringify(b.objects)).digest("hex");
    const had = memo.scenes[b.key];
    if (had && had.hash === hash) continue;
    const made = await oasis.call("self_craft_scene", {
      worldId: WORLD, name: b.name, objects: b.objects,
      position: [ORIGIN[0] + b.offsetX, ORIGIN[1], ORIGIN[2]],
    });
    memo.scenes[b.key] = { id: made.id, hash };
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

// ---------- the stones ----------
const stoneAt = (s) => [ORIGIN[0] + SPACING + s[0], ORIGIN[2] + s[2]];
const [AX, AZ] = stoneAt(STONE_APPROVE);
const [RX, RZ] = stoneAt(STONE_REFUSE);
let stand = { offerId: null, armed: false, on: null, since: 0 };

async function hostStandsOn() {
  const info = await oasis.call("get_world_info", {});
  if (info.worldId !== WORLD) return "away"; // the host is looking at another world
  const state = await oasis.call("get_world_state", { worldId: WORLD });
  const p = state.livePlayerAvatar?.position;
  const seen = Date.parse(state.livePlayerUpdatedAt ?? "");
  if (!p || !Number.isFinite(seen) || Date.now() - seen > 8000) return "away";
  if (Math.hypot(p[0] - AX, p[2] - AZ) <= STONE_RADIUS) return "approve";
  if (Math.hypot(p[0] - RX, p[2] - RZ) <= STONE_RADIUS) return "refuse";
  return "off";
}

async function watchStones(state) {
  const offer = offerOnTheStones(state);
  if (!offer) { stand = { offerId: null, armed: false, on: null, since: 0 }; return false; }
  if (stand.offerId !== offer.id) stand = { offerId: offer.id, armed: false, on: null, since: 0 };
  const where = await hostStandsOn();
  if (where === "away") { stand.on = null; return false; }
  // A new offer can only be decided by someone who stepped onto the stone after it appeared.
  if (where === "off") { stand.armed = true; stand.on = null; return false; }
  if (!stand.armed) return false;
  if (stand.on !== where) { stand.on = where; stand.since = Date.now(); log(`the host stepped on "${where}" for offer #${offer.id}`); return false; }
  if (Date.now() - stand.since < DWELL_MS) return false;
  const decision = where === "approve" ? "approved" : "refused";
  await store.decideOffer(offer.id, decision, HOST_NAME);
  log(`offer #${offer.id} ${decision} by ${HOST_NAME}`);
  stand = { offerId: null, armed: false, on: null, since: 0 };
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
  if (!AUTO || round) return;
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

// ---------- the loop ----------
const READ_EVERY_MS = store.kind === "github" ? 10_000 : 2_000;

async function main() {
  log(`the desk mirrors ${store.kind === "github" ? `github.com/${store.repo}` : "the local file"} into world ${WORLD} at ${ORIGIN.join(",")}`);
  await sweepStrays();
  let state = null, lastRead = 0, lastSweep = Date.now();
  for (;;) {
    try {
      if (!state || Date.now() - lastRead >= READ_EVERY_MS) {
        state = await store.snapshot();
        lastRead = Date.now();
        const n = await draw(state);
        if (n) log(`redrew ${n} board${n > 1 ? "s" : ""}: ${state.messages.length} messages, ${state.tasks.length} tasks, ${state.offers.length} offers`);
        maybeWakeAgent(state);
      }
      if (ONCE) return;
      serveRiteRequest(log);
      // Others build in the same world. If a save of theirs dropped a board or brought back an old
      // copy, put it right within a minute.
      if (Date.now() - lastSweep > 45_000) {
        lastSweep = Date.now();
        const before = Object.keys(memo.scenes).length;
        await sweepStrays();
        if (Object.keys(memo.scenes).length < before) { log("a board was gone from the world: drawing it again"); await draw(state); }
      }
      if (await watchStones(state)) lastRead = 0; // decided: read and redraw at once
    } catch (e) {
      log(`error: ${e.message}`);
      await sleep(3000);
    }
    await sleep(700);
  }
}
main();
