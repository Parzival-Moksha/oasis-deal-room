#!/usr/bin/env node
// Start one rite: node rite.mjs "<the founder's idea in one sentence>"
//
// Makes runs/<runId>/, then runs Grok Build headless. Grok gets image_gen and the five tools of
// tools-server.mjs, and nothing else:
//   --tools image_gen        the only built-in tool (no terminal, no file tools, no web)
//   --plugin-dir ./plugin    attaches tools-server.mjs as the MCP server "rite", for this one process.
//                            Nothing is written to ~/.grok.
//   .grok/config.toml here   keeps the owner's global plugins (their own MCP servers) out of this folder
//   --deny MCPTool(x__*)     for every other MCP server Grok still finds, as a second lock
// Watch it, and press the red stone, in the console: node console.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  CONSOLE_URL, CURRENT, ROOT, RUNS, RUN_ID, STONES,
  currentRun, newRunId, readJson, runDir, writeJson,
} from "./lib.mjs";

const GROK = process.env.GROK_BIN || path.join(os.homedir(), ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
const PLUGIN_DIR = path.join(ROOT, "plugin");
const RULES_FILE = path.join(ROOT, "rite-rules.md");
const MAX_SECONDS = 600; // the whole rite, Grok included

// ---------- arguments ----------
const argv = process.argv.slice(2);
let runId = null;
const words = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--") { words.push(...argv.slice(i + 1)); break; }
  if (argv[i] === "--run") { runId = argv[++i]; continue; }
  words.push(argv[i]);
}
const idea = words.join(" ").replace(/\s+/g, " ").trim();
const say = (line) => console.log(line);
function die(msg, code = 1) { console.error("error: " + msg); process.exit(code); }

if (!idea) die('give the idea in one sentence:  node rite.mjs "a marketplace where farmers sell directly to restaurants"');
if ([...idea].length < 8 || [...idea].length > 400) die("the idea must be between 8 and 400 characters.");
if (runId === null) runId = newRunId();
if (!RUN_ID.test(String(runId))) die("bad run id.");
if (!fs.existsSync(GROK)) die(`Grok Build is not at ${GROK}. Set GROK_BIN to its path.`);

// ---------- one run at a time ----------
fs.mkdirSync(RUNS, { recursive: true });
const live = currentRun();
if (live) die(`a rite is already running (${live.runId}). Only one at a time.`, 2);
const dir = runDir(runId);
if (fs.existsSync(dir)) die("that run already exists.");
fs.mkdirSync(dir);
const startedAt = new Date();
writeJson(path.join(dir, "state.json"), {
  runId, idea, startedAt: startedAt.toISOString(), status: "running", done: false, events: [],
});
writeJson(CURRENT, { runId, pid: process.pid, startedAt: startedAt.toISOString() });
writeJson(path.join(dir, "run.json"), { runId, idea, pid: process.pid, startedAt: startedAt.toISOString() });

// ---------- the fence ----------
// The plugin folder holds one thing: the MCP server "rite". Written each run, so the folder can move.
fs.mkdirSync(PLUGIN_DIR, { recursive: true });
writeJson(path.join(PLUGIN_DIR, "plugin.json"), {
  name: "rite",
  version: "0.1.0",
  description: "The five tools of the rite: picture, lore, page, sign, minted.",
  mcpServers: { rite: { command: process.execPath, args: [path.join(ROOT, "tools-server.mjs")] } },
});

// Ask Grok which MCP servers it finds for this folder. Each of them is denied by name.
function otherServers() {
  const found = new Set();
  try {
    const r = spawnSync(GROK, ["inspect", "--json"], { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 30_000 });
    for (const s of JSON.parse(r.stdout).mcpServers ?? []) {
      if (typeof s.name === "string" && /^[A-Za-z0-9_.-]+$/.test(s.name) && s.name !== "rite") found.add(s.name);
    }
  } catch {
    found.add("oasis"); // could not ask: deny the one we know the owner has
  }
  return [...found];
}
const denied = otherServers();

const promptFile = path.join(dir, "prompt.txt");
fs.writeFileSync(promptFile, `Perform the rite for this idea.\n\n<idea>\n${idea.replace(/<\/?idea>/gi, "")}\n</idea>\n`);
const rules = fs.readFileSync(RULES_FILE, "utf8");

const grokArgs = [
  "--prompt-file", promptFile,
  "--rules", rules,
  "--plugin-dir", PLUGIN_DIR,
  "--tools", "image_gen",
  "--permission-mode", "dontAsk",
  "--allow", "MCPTool(rite__*)",
  "--deny", "Read(**)",
  "--deny", "Bash(*)",
  "--deny", "Edit(**)",
  "--deny", "WebFetch(*)",
  ...denied.flatMap((name) => ["--deny", `MCPTool(${name}__*)`]),
  "--disable-web-search",
  "--no-memory",
  "--no-subagents",
  "--no-plan",
  "--max-turns", "40",
  "--cwd", ROOT,
  "--output-format", "stream-json",
];

say(`rite ${runId}`);
say(`idea: ${idea}`);
say(`watch and approve: ${CONSOLE_URL}/?run=${runId}`);
if (denied.length) say(`other MCP servers denied: ${denied.join(", ")}`);

// ---------- Grok ----------
// stdin is inherited on purpose: with one inherited handle, Windows gives Grok a console of its own
// (hidden by windowsHide) when we have none, and the MCP server Grok starts inherits that hidden
// console instead of opening a window.
const log = fs.createWriteStream(path.join(dir, "grok.log"));
const child = spawn(GROK, grokArgs, {
  cwd: ROOT,
  env: { ...process.env, RITE_RUN_ID: runId },
  shell: false,
  windowsHide: true,
  stdio: ["inherit", "pipe", "pipe"],
});
const killer = setTimeout(() => { say("the rite took too long. Stopping Grok."); try { child.kill(); } catch {} }, MAX_SECONDS * 1000);

let sessionId = null, finalText = "", result = null, buffer = "", errText = "";
const calls = [];

function onLine(line) {
  if (!line.trim()) return;
  let ev;
  try { ev = JSON.parse(line); } catch { log.write(line + "\n"); return; }
  if (ev.type === "thinking") return; // not kept
  log.write(line + "\n");
  if (ev.session_id) sessionId = ev.session_id;
  if (ev.type === "assistant") {
    const text = (ev.message?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
    if (text) { finalText = text; say(`grok: ${text.replace(/\s+/g, " ").slice(0, 300)}`); }
  } else if (ev.type === "tool_call" && ev.subtype === "started") {
    const f = ev.tool_call?.function ?? {};
    let name = f.name;
    try { if (name === "use_tool") name = JSON.parse(f.arguments).tool_name || name; } catch {}
    calls.push(name);
    say(`  -> ${name}`);
  } else if (ev.type === "result") {
    result = ev;
  }
}
child.stdout.on("data", (d) => {
  buffer += d;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) { onLine(buffer.slice(0, i)); buffer = buffer.slice(i + 1); }
});
child.stderr.on("data", (d) => { errText = (errText + d).slice(-4000); });

function finish(exitCode, spawnError) {
  clearTimeout(killer);
  if (buffer) onLine(buffer);
  if (errText.trim()) log.write(`--- stderr ---\n${errText}\n`);
  log.end();
  const endedAt = new Date();
  const stateFile = path.join(dir, "state.json");
  const state = readJson(stateFile) ?? { events: [] };
  const approvalFile = path.join(dir, "approval.json");
  const approval = readJson(approvalFile);
  // The tool server is gone now, so this process may close the record.
  if (approval && approval.status === "waiting") {
    writeJson(approvalFile, { ...approval, status: "expired", decidedAt: endedAt.toISOString(), note: "Grok stopped before anyone pressed" });
    if (!state.done) state.status = "expired";
  }
  if (!state.done) {
    if (!["refused", "expired"].includes(state.status)) state.status = "stopped";
    state.done = true;
  }
  state.endedAt = endedAt.toISOString();
  writeJson(stateFile, state);

  // When each stone first lit, in seconds from the start.
  const t0 = startedAt.getTime();
  const steps = {};
  for (const stone of STONES) {
    const ev = (state.events ?? []).filter((e) => e.tool === stone && e.ok && !e.waiting).pop();
    // `sign` also answers ok when the human refused or nobody pressed: its stone is lit only by a coin.
    if (ev && (stone !== "sign" || state.coin)) steps[stone] =Math.round((Date.parse(ev.time) - t0) / 100) / 10;
  }
  const ask = approval?.askedAt ? Math.round((Date.parse(approval.askedAt) - t0) / 100) / 10 : null;
  writeJson(path.join(dir, "run.json"), {
    runId, idea, pid: process.pid,
    startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString(),
    seconds: Math.round((endedAt - startedAt) / 100) / 10,
    exitCode, spawnError: spawnError ?? null,
    outcome: state.status,
    sessionId, toolCalls: calls, deniedServers: denied,
    stepSeconds: steps, askedAtSeconds: ask,
    grokSeconds: result?.duration_ms ? Math.round(result.duration_ms / 100) / 10 : null,
    costUsd: result?.total_cost_usd ?? null,
    finalText: finalText.slice(0, 2000),
  });
  const cur = readJson(CURRENT);
  if (cur && cur.runId === runId) { try { fs.unlinkSync(CURRENT); } catch {} }

  say("");
  say(`outcome: ${state.status} after ${Math.round((endedAt - startedAt) / 1000)} s`);
  for (const [k, v] of Object.entries(steps)) say(`  ${k.padEnd(8)} at ${v} s`);
  if (state.coin) {
    say(`coin: ${state.coin.mint}`);
    say(`${(state.coin.explorer || "Solscan").toLowerCase()}: ${state.coin.solscan}`);
    say(`page: ${CONSOLE_URL}/runs/${runId}/index.html`);
  }
  if (spawnError) say(`Grok could not start: ${spawnError}`);
  else if (exitCode !== 0) say(`Grok exited with code ${exitCode}. See ${path.join(dir, "grok.log")}`);
  process.exit(state.status === "done" ? 0 : ["refused", "expired"].includes(state.status) ? 3 : 1);
}

let finished = false;
child.on("error", (e) => { if (!finished) { finished = true; finish(-1, String(e.message)); } });
child.on("close", (code) => { if (!finished) { finished = true; finish(code ?? -1); } });
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
  process.on(sig, () => { try { child.kill(); } catch {} });
}
