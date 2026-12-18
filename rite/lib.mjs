// Shared by tools-server.mjs, rite.mjs and console.mjs: where things live, and safe JSON files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const RUNS = path.join(ROOT, "runs");
export const CURRENT = path.join(RUNS, "current.json"); // the one run that is live right now
export const MINT_DIR = path.resolve(ROOT, "..", "mint");
export const MINT_SCRIPT = path.join(MINT_DIR, "mint.mjs");
export const GROK_SESSIONS = path.join(os.homedir(), ".grok", "sessions");

export const CONSOLE_PORT = Number(process.env.RITE_PORT || 4788);
export const CONSOLE_URL = `http://127.0.0.1:${CONSOLE_PORT}`;

export const STONES = ["picture", "lore", "page", "sign", "minted"];
export const TEMPLATES = ["stone", "paper", "neon"];

// How long the red stone waits for a human before the ask is void.
export const APPROVAL_WINDOW_MS = 200_000;

export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;

export function newRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

export function runDir(runId) {
  if (!RUN_ID.test(String(runId))) throw new Error("bad run id");
  return path.join(RUNS, runId);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function readJson(file, fallback = null) {
  for (let i = 0; i < 5; i++) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return fallback;
      sleepSync(20); // another process is in the middle of a rename
    }
  }
  return fallback;
}

// Write to a temp file, then rename over the target, so a reader never sees half a file.
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        try { fs.unlinkSync(tmp); } catch {}
        throw e;
      }
      sleepSync(15); // Windows: a reader had the file open
    }
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// The live run, or null. A lock left behind by a dead process does not count.
export function currentRun() {
  const cur = readJson(CURRENT);
  if (!cur || !RUN_ID.test(String(cur.runId))) return null;
  if (!pidAlive(cur.pid)) return null;
  return cur;
}

export function listRuns() {
  if (!fs.existsSync(RUNS)) return [];
  return fs.readdirSync(RUNS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && RUN_ID.test(d.name))
    .map((d) => d.name)
    .sort();
}

export function sniffImage(file) {
  const fd = fs.openSync(file, "r");
  try {
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}
