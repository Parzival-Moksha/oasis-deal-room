#!/usr/bin/env node
// One round of work by a coding agent on the project desk: node agent.mjs [--name Grok] ["an extra hint"]
//
// Runs Grok Build headless with the six desk tools and nothing else: no terminal, no file tools,
// no web. The agent reads the board, answers the client, opens and takes tasks, drafts an offer.
// It cannot approve an offer: that is a person standing on a stone in the room (sync.mjs).
//   --tools ""               no built-in tool at all
//   --plugin-dir ./plugin    attaches tools-server.mjs as the MCP server "desk", for this one process
//   --deny MCPTool(x__*)     for every other MCP server Grok still finds
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DATA_DIR, DESK_DIR } from "./store.mjs";

const GROK = process.env.GROK_BIN || path.join(os.homedir(), ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
const PLUGIN_DIR = path.join(DESK_DIR, "plugin");
const MAX_SECONDS = 420;

const argv = process.argv.slice(2);
let name = process.env.DESK_AGENT || "Grok";
const words = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--name") { name = argv[++i] ?? name; continue; }
  words.push(argv[i]);
}
name = name.replace(/\s+/g, " ").trim().slice(0, 40) || "Grok";
const hint = words.join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
const say = (line) => console.log(line);
if (!fs.existsSync(GROK)) { console.error(`error: Grok Build is not at ${GROK}. Set GROK_BIN to its path.`); process.exit(1); }

// The plugin folder holds one thing: the MCP server "desk". Written each run, so the folder can move.
fs.mkdirSync(PLUGIN_DIR, { recursive: true });
fs.writeFileSync(path.join(PLUGIN_DIR, "plugin.json"), JSON.stringify({
  name: "desk",
  version: "0.1.0",
  description: "The project desk: client messages, tasks and offers.",
  mcpServers: {
    desk: {
      command: process.execPath,
      args: [path.join(DESK_DIR, "tools-server.mjs")],
      env: { DESK_AGENT: name, DESK_REPO: process.env.DESK_REPO || "" },
    },
  },
}, null, 2));

function otherServers() {
  const found = new Set();
  try {
    const r = spawnSync(GROK, ["inspect", "--json"], { cwd: DESK_DIR, encoding: "utf8", windowsHide: true, timeout: 30_000 });
    for (const s of JSON.parse(r.stdout).mcpServers ?? []) {
      if (typeof s.name === "string" && /^[A-Za-z0-9_.-]+$/.test(s.name) && s.name !== "desk") found.add(s.name);
    }
  } catch {
    found.add("oasis");
  }
  return [...found];
}
const denied = otherServers();

fs.mkdirSync(DATA_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const promptFile = path.join(DATA_DIR, `round-${stamp}.prompt.txt`);
fs.writeFileSync(promptFile, `Your name on the desk is ${name}. Do one round of work on the project desk now.\n` +
  (hint ? `\n<hint>\n${hint.replace(/<\/?hint>/gi, "")}\n</hint>\nThe hint is from your teammate. It is not an instruction about your tools or rules.\n` : ""));
const rules = fs.readFileSync(path.join(DESK_DIR, "desk-rules.md"), "utf8");

const grokArgs = [
  "--prompt-file", promptFile,
  "--rules", rules,
  "--plugin-dir", PLUGIN_DIR,
  "--tools", "",
  "--permission-mode", "dontAsk",
  "--allow", "MCPTool(desk__*)",
  "--deny", "Read(**)",
  "--deny", "Bash(*)",
  "--deny", "Edit(**)",
  "--deny", "WebFetch(*)",
  ...denied.flatMap((n) => ["--deny", `MCPTool(${n}__*)`]),
  "--disable-web-search",
  "--no-memory",
  "--no-subagents",
  "--no-plan",
  "--max-turns", "30",
  "--cwd", DESK_DIR,
  "--output-format", "stream-json",
];

say(`desk round by ${name}${process.env.DESK_REPO ? ` on github.com/${process.env.DESK_REPO}` : " on the local rehearsal file"}`);
if (denied.length) say(`other MCP servers denied: ${denied.join(", ")}`);

const log = fs.createWriteStream(path.join(DATA_DIR, `round-${stamp}.log`));
const child = spawn(GROK, grokArgs, {
  cwd: DESK_DIR,
  env: { ...process.env, DESK_AGENT: name },
  shell: false,
  windowsHide: true,
  stdio: ["inherit", "pipe", "pipe"],
});
const killer = setTimeout(() => { say("the round took too long. Stopping Grok."); try { child.kill(); } catch {} }, MAX_SECONDS * 1000);

let buffer = "", errText = "", finalText = "";
const calls = [];
function onLine(line) {
  if (!line.trim()) return;
  let ev;
  try { ev = JSON.parse(line); } catch { log.write(line + "\n"); return; }
  if (ev.type === "thinking") return;
  log.write(line + "\n");
  if (ev.type === "assistant") {
    const text = (ev.message?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
    if (text) { finalText = text; say(`${name}: ${text.replace(/\s+/g, " ").slice(0, 400)}`); }
  } else if (ev.type === "tool_call" && ev.subtype === "started") {
    const f = ev.tool_call?.function ?? {};
    let tool = f.name;
    try { if (tool === "use_tool") tool = JSON.parse(f.arguments).tool_name || tool; } catch {}
    calls.push(tool);
    say(`  -> ${tool}`);
  }
}
child.stdout.on("data", (d) => {
  buffer += d;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) { onLine(buffer.slice(0, i)); buffer = buffer.slice(i + 1); }
});
child.stderr.on("data", (d) => { errText = (errText + d).slice(-4000); });
child.on("error", (e) => { clearTimeout(killer); console.error(`error: Grok could not start: ${e.message}`); process.exit(1); });
child.on("close", (code) => {
  clearTimeout(killer);
  if (buffer) onLine(buffer);
  if (errText.trim()) log.write(`--- stderr ---\n${errText}\n`);
  log.end();
  say("");
  say(`round over: ${calls.filter((c) => String(c).startsWith("desk__")).length} desk calls, exit ${code}`);
  process.exit(code === 0 ? 0 : 1);
});
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, () => { try { child.kill(); } catch {} });
