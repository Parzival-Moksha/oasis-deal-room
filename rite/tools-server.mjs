#!/usr/bin/env node
// The five tools of the rite, as an MCP server on stdio: picture, lore, page, sign, minted.
// Grok calls them. Everything they do lands in runs/<runId>/, and state.json there is the record.
//
// The fence around money, all of it in this file:
//   - `sign` never mints on its own word. It asks, and a human must write "approved" into
//     approval.json: by standing on the red stone in the room (desk/sync.mjs reads the host's body)
//     or through the console page. Grok has no tool that can write that file.
//   - The only program this server can start is `node ../mint/mint.mjs coin ...`, with a fixed list of
//     flags, as an argument array (no shell). `--cluster`, `--keypair`, `--yes-mainnet` are never passed,
//     and the RPC is pinned to devnet.
//   - No value may start with "-": mint.mjs reads any such value as a flag, so a coin named "--send"
//     would otherwise mint during the dry run.
//   - This server never opens the wallet file. It reads mint.mjs's printed record, which holds public
//     addresses only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  APPROVAL_WINDOW_MS, CONSOLE_URL, GROK_SESSIONS, MINT_DIR, MINT_SCRIPT, ROOT, RUN_ID, TEMPLATES,
  currentRun, readJson, runDir, sniffImage, writeJson,
} from "./lib.mjs";
import { renderPage, stamp } from "./templates.mjs";

const DEVNET_RPC = "https://api.devnet.solana.com";
// The network the coin is made on. Solana's test network by default; RITE_CHAIN=fuji makes it on
// Avalanche's test network instead (a plain coin with a fixed supply, so there is no first buy there).
// Both are test money. Neither can be pointed at a real-money network from here.
const CHAINS = {
  solana: {
    label: "Solana devnet", cluster: "devnet", unit: "SOL", maxFirstBuy: 0.1, explorer: "Solscan",
    token: (mint) => `https://solscan.io/token/${mint}?cluster=devnet`,
    tx: (sig) => `https://solscan.io/tx/${sig}?cluster=devnet`,
  },
  fuji: {
    label: "Avalanche Fuji testnet", cluster: "fuji", unit: "AVAX", maxFirstBuy: 0, explorer: "Snowtrace",
    token: (mint) => `https://testnet.snowtrace.io/address/${mint}`,
    tx: (sig) => `https://testnet.snowtrace.io/tx/${sig}`,
  },
};
const CHAIN = CHAINS[process.env.RITE_CHAIN === "fuji" ? "fuji" : "solana"];
const AVALANCHE_SCRIPT = path.join(MINT_DIR, "avalanche.mjs");
const MAX_FIRST_BUY_SOL = CHAIN.maxFirstBuy;
const MAX_ASKS = 2; // a failed mint may be asked for once more, and needs a new press of the stone
// One `sign` call waits this long for the human before it answers "waiting". Measured on 18 Dec with 12 s:
// Grok stopped by itself after 12 identical "waiting" answers, 32 s before the ask ran out. With 25 s the
// whole window is 8 calls.
const SIGN_WAIT_MS = 25_000;
// Where the coin's metadata and picture are said to live. In the rehearsal that is the local console.
const PUBLIC_BASE = (process.env.RITE_PUBLIC_BASE || CONSOLE_URL).replace(/\/$/, "");

class ToolError extends Error {}
const fail = (msg) => { throw new ToolError(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the run ----------
function activeRunId() {
  const fromEnv = process.env.RITE_RUN_ID;
  if (fromEnv && RUN_ID.test(fromEnv)) return fromEnv;
  const cur = currentRun();
  if (!cur) fail("no rite is running. Nothing can be done until a rite is started.");
  return cur.runId;
}

function openRun() {
  const runId = activeRunId();
  const dir = runDir(runId);
  const stateFile = path.join(dir, "state.json");
  const state = readJson(stateFile);
  if (!state) fail("the run folder has no state.json. The rite was not started properly.");
  return {
    runId, dir, state,
    approvalFile: path.join(dir, "approval.json"),
    save() { writeJson(stateFile, state); },
    approval() { return readJson(path.join(dir, "approval.json")); },
  };
}

function logEvent(run, tool, ok, summary, ms) {
  const ev = { time: new Date().toISOString(), tool, ok, summary, ms };
  const last = run.state.events[run.state.events.length - 1];
  // A row of "still waiting" answers is one line in the log, not twenty.
  if (last && last.tool === "sign" && tool === "sign" && last.waiting && ev.summary === last.summary) {
    last.time = ev.time;
    last.ms = (last.ms || 0) + ms;
    last.polls = (last.polls || 1) + 1;
  } else {
    if (tool === "sign" && /^waiting/.test(summary)) ev.waiting = true;
    run.state.events.push(ev);
  }
  run.save();
}

// ---------- picture ----------
const under = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

function sessionImagesSince(sinceMs) {
  // Grok keeps a folder per working directory, named after the url-encoded path.
  const found = [];
  let dirs = [];
  try { dirs = fs.readdirSync(GROK_SESSIONS, { withFileTypes: true }); } catch { return found; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    let decoded;
    try { decoded = decodeURIComponent(d.name); } catch { continue; }
    if (path.resolve(decoded).toLowerCase() !== ROOT.toLowerCase()) continue;
    const cwdDir = path.join(GROK_SESSIONS, d.name);
    for (const s of fs.readdirSync(cwdDir, { withFileTypes: true })) {
      if (!s.isDirectory()) continue;
      const images = path.join(cwdDir, s.name, "images");
      let files = [];
      try { files = fs.readdirSync(images); } catch { continue; }
      for (const f of files) {
        const full = path.join(images, f);
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.mtimeMs >= sinceMs) found.push({ full, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function toolPicture(run, args) {
  if (run.state.coin) fail("the coin is already minted. The picture cannot change now.");
  if (run.approval()) fail("the red stone was already asked for. The picture cannot change now.");
  let given = typeof args.path === "string" ? args.path.trim().replace(/^["']|["']$/g, "") : "";
  if (given.startsWith("file:///")) given = decodeURIComponent(given.slice(8));
  if (given.startsWith("~")) given = path.join(os.homedir(), given.slice(1));

  let source = null;
  let how = "the path given";
  if (given) {
    const candidate = path.isAbsolute(given) ? given : path.resolve(run.dir, given);
    if (fs.existsSync(candidate)) source = candidate;
  }
  if (!source) {
    // Grok's answer sometimes names only the file. Take the newest picture made during this run.
    const since = Date.parse(run.state.startedAt) - 2000;
    const recent = sessionImagesSince(since);
    if (!recent.length) {
      fail(given
        ? `no file at "${given}", and no picture was made during this rite. Make one with image_gen, then call picture with the full path of the saved file.`
        : "no picture was made during this rite yet. Make one with image_gen first, then call picture with the full path of the saved file.");
    }
    source = recent[0].full;
    how = "the newest picture made in this rite";
  }

  const real = fs.realpathSync(source);
  const sessions = fs.existsSync(GROK_SESSIONS) ? fs.realpathSync(GROK_SESSIONS) : GROK_SESSIONS;
  const runReal = fs.realpathSync(run.dir);
  if (!under(real, sessions) && !under(real, runReal)) {
    fail("refused: the picture must be a file image_gen saved (under the .grok sessions folder) or a file in the run folder. No other path is read.");
  }
  const st = fs.statSync(real);
  if (!st.isFile()) fail("refused: that path is not a file.");
  if (st.size < 512 || st.size > 25 * 1024 * 1024) fail(`refused: the file is ${st.size} bytes. A picture must be between 512 bytes and 25 MB.`);
  const mime = sniffImage(real);
  if (!mime) fail("refused: the file is not a JPEG, PNG or WebP picture.");

  const dest = path.join(run.dir, "coin.jpg");
  if (real.toLowerCase() !== path.resolve(runReal, "coin.jpg").toLowerCase()) fs.copyFileSync(real, dest);
  run.state.picture = { file: "coin.jpg", bytes: st.size, mime, at: new Date().toISOString() };
  return {
    summary: `picture saved (${Math.round(st.size / 1024)} KB, ${mime})`,
    text: `Picture registered as coin.jpg (${st.size} bytes, ${mime}), taken from ${how}. Next: lore, then page.`,
  };
}

// ---------- lore ----------
function cleanLine(v, what, { min, max, bytes = false }) {
  if (typeof v !== "string") fail(`${what} is missing. Give it as text.`);
  const s = v.replace(/\s+/g, " ").trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) fail(`${what} has control characters in it.`);
  if (s.startsWith("-")) fail(`${what} must not start with "-".`);
  const len = bytes ? Buffer.byteLength(s) : [...s].length;
  const unit = bytes ? "bytes" : "characters";
  if (len < min) fail(`${what} is too short (${len} ${unit}, at least ${min}).`);
  if (len > max) fail(`${what} is too long (${len} ${unit}, at most ${max}). Shorten it and call lore again.`);
  return s;
}

function toolLore(run, args) {
  if (run.state.coin) fail("the coin is already minted. Its name cannot change.");
  if (run.approval()) fail("the red stone was already asked for with this name and ticker. Lore is locked.");
  const name = cleanLine(args.name, "name", { min: 2, max: 32, bytes: true });
  if (typeof args.ticker !== "string") fail("ticker is missing.");
  const ticker = args.ticker.trim().replace(/^\$/, "").toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(ticker)) fail("ticker must be 2 to 10 letters or digits, nothing else (for example FARM).");
  const pitch = cleanLine(args.pitch, "pitch", { min: 10, max: 200 });
  if (typeof args.story !== "string") fail("story is missing.");
  const story = args.story.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(story)) fail("story has control characters in it.");
  const storyLen = [...story].length;
  if (storyLen < 40) fail(`story is too short (${storyLen} characters, at least 40).`);
  if (storyLen > 600) fail(`story is too long (${storyLen} characters, at most 600). Shorten it and call lore again.`);
  const template = typeof args.template === "string" ? args.template.trim().toLowerCase() : "";
  if (!TEMPLATES.includes(template)) fail(`template must be one of: ${TEMPLATES.join(", ")}.`);

  run.state.lore = { name, ticker, pitch, story, template, at: new Date().toISOString() };
  return {
    summary: `${name} ($${ticker}), template ${template}`,
    text: `Lore set: ${name} ($${ticker}), template "${template}". Next: page (needs the picture too).`,
  };
}

// ---------- page ----------
function toolPage(run) {
  if (!run.state.lore) fail("call lore first: the page needs a name, ticker, pitch and story.");
  if (!run.state.picture) fail("call picture first: the page needs the coin picture.");
  if (run.state.done) fail("this rite is finished. The page is final.");
  const { name, ticker, pitch, story, template } = run.state.lore;
  const coin = run.state.coin && run.state.minted ? run.state.coin : null;
  const html = renderPage({ template, name, ticker, pitch, story, coin });
  fs.writeFileSync(path.join(run.dir, "index.html"), html);
  run.state.page = {
    file: "index.html", template, bytes: Buffer.byteLength(html),
    url: `${CONSOLE_URL}/runs/${run.runId}/index.html`, at: new Date().toISOString(),
  };
  return {
    summary: `page rendered with template ${template}`,
    text: `Page rendered (index.html, template "${template}"). The coin address is not on it yet: minted stamps it. Next: sign.`,
  };
}

// ---------- sign ----------
// The one command this server can run. Every value is checked; the list of flags is fixed.
function mintArgv({ name, ticker, pitch, imageUrl, firstBuySol, send }) {
  const values = [name, ticker, pitch, imageUrl, `${PUBLIC_BASE}/meta`, DEVNET_RPC];
  for (const v of values) {
    if (typeof v !== "string" || v.length === 0 || v.startsWith("-")) fail("refused: a value for the mint is empty or starts with \"-\".");
  }
  if (CHAIN.cluster === "fuji") {
    // The Avalanche script takes no network, node or wallet argument at all: it is pinned to Fuji inside.
    const argv = [AVALANCHE_SCRIPT, "coin", "--name", name, "--symbol", ticker, "--base-url", `${PUBLIC_BASE}/meta`, "--description", pitch, "--image", imageUrl];
    if (send === true) argv.push("--send");
    return argv;
  }
  const argv = [
    MINT_SCRIPT, "coin",
    "--name", name,
    "--symbol", ticker,
    "--base-url", `${PUBLIC_BASE}/meta`,
    "--description", pitch,
    "--image", imageUrl,
    "--rpc", DEVNET_RPC,
  ];
  if (firstBuySol > 0) argv.push("--buy", firstBuySol.toFixed(3));
  if (send === true) argv.push("--send");
  for (const banned of ["--cluster", "mainnet", "--yes-mainnet", "--keypair", "--as", "--config", "--uri", "--priority"]) {
    if (argv.includes(banned)) fail("refused: a forbidden argument reached the mint.");
  }
  return argv;
}

function runMint(argv) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.SOLANA_RPC_URL; // the RPC is the devnet one given on the command line, nothing else
    const child = spawn(process.execPath, argv, {
      cwd: MINT_DIR, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 150_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

function parseMint({ code, out, err }) {
  const m = out.match(/^\{$[\s\S]*?^\}$/m);
  let record = null;
  if (m) { try { record = JSON.parse(m[0]); } catch {} }
  const simFailed = /simulation FAILED/.test(out);
  const holds = out.match(/holds ([0-9.]+) (?:SOL|AVAX)/);
  const errLine = (err.split(/\r?\n/).find((l) => l.startsWith("error:")) || "").slice(0, 300);
  return { code, record, simFailed, walletSol: holds ? Number(holds[1]) : null, errLine };
}

function coinFromRecord(record, firstBuySol) {
  if (record.cluster !== CHAIN.cluster) fail(`refused: the mint did not run on ${CHAIN.label}.`);
  if (typeof record.mint !== "string" || !record.mint) fail("refused: the mint gave no coin address.");
  return {
    mint: record.mint,
    pool: record.pool ?? null,
    creator: record.creator,
    signature: record.signature,
    costSol: record.costSol,
    firstBuySol,
    uri: record.uri,
    cluster: CHAIN.cluster,
    chain: CHAIN.label,
    unit: CHAIN.unit,
    explorer: CHAIN.explorer,
    solscan: CHAIN.token(record.mint), // the coin's page on the chain's explorer (the field keeps its first name)
    solscanTx: CHAIN.tx(record.signature),
    at: record.at,
  };
}

async function askForStone(run, args, attempt) {
  let buy = args.firstBuySol ?? 0;
  if (typeof buy === "string" && buy.trim() !== "") buy = Number(buy);
  if (typeof buy !== "number" || !Number.isFinite(buy) || buy < 0) fail("firstBuySol must be a number of SOL, 0 or more.");
  if (CHAIN.maxFirstBuy === 0) buy = 0; // no first buy on this network: the coin is simply created
  if (buy > MAX_FIRST_BUY_SOL) fail(`firstBuySol is capped at ${MAX_FIRST_BUY_SOL} SOL. Ask again with ${MAX_FIRST_BUY_SOL} or less.`);
  buy = Math.round(buy * 1000) / 1000;
  const { name, ticker, pitch } = run.state.lore;
  const imageUrl = `${PUBLIC_BASE}/runs/${run.runId}/coin.jpg`;

  const res = parseMint(await runMint(mintArgv({ name, ticker, pitch, imageUrl, firstBuySol: buy, send: false })));
  if (res.code !== 0 || !res.record) fail(`the dry run of the mint did not work${res.errLine ? ` (${res.errLine})` : ""}. Nothing was spent. You may call sign once more.`);
  if (res.simFailed || typeof res.record.costSol !== "number") {
    fail(`the dry run of the mint failed on chain${res.walletSol !== null ? ` (the wallet holds ${res.walletSol} ${CHAIN.unit})` : ""}. Nothing was spent. You may call sign once more.`);
  }
  if (res.record.cluster !== CHAIN.cluster || res.record.sent !== false) fail(`refused: the dry run was not a ${CHAIN.label} dry run.`);

  const costSol = res.record.costSol;
  const approval = {
    status: "waiting",
    attempt,
    costSol,
    firstBuySol: buy,
    createSol: buy > 0 ? Math.round((costSol - buy) * 1e9) / 1e9 : costSol,
    walletSol: res.walletSol,
    name, ticker,
    cluster: CHAIN.cluster,
    chain: CHAIN.label,
    unit: CHAIN.unit,
    askedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + APPROVAL_WINDOW_MS).toISOString(),
  };
  writeJson(run.approvalFile, approval);
  run.state.status = "waiting";
  return approval;
}

const waitingText = (a) => {
  const left = Math.max(0, Math.round((Date.parse(a.expiresAt) - Date.now()) / 1000));
  return `waiting for the human to press the red stone. It would spend ${a.costSol} ${CHAIN.unit} of test money ` +
    `(${a.createSol} to create the coin, ${a.firstBuySol} to buy). Nothing is minted yet. ` +
    `Call sign again (same arguments) to keep waiting; ${left} seconds are left.`;
};

async function toolSign(run, args) {
  if (!run.state.lore) fail("call lore first: there is no name or ticker to mint.");
  if (!run.state.picture) fail("call picture first: the coin needs its picture.");
  if (!run.state.page) fail("call page first: the coin page must exist before the mint.");
  if (run.state.coin) {
    return { summary: `already minted ${run.state.coin.mint}`, text: `Already minted: ${run.state.coin.mint}. Do not sign again. Next: minted.` };
  }

  let approval = run.approval();

  if (approval && approval.status === "failed") {
    if ((approval.attempt || 1) >= MAX_ASKS) fail("the mint failed twice. Stop here and tell the founder. Nothing more will be tried.");
    approval = null; // ask again: a new dry run, and the human must press again
  }
  if (!approval) {
    const attempt = (run.approval()?.attempt || 0) + 1;
    approval = await askForStone(run, args, attempt);
    run.save();
  }

  // Wait a little for the human inside this one call, so Grok does not have to ask every second.
  const until = Date.now() + SIGN_WAIT_MS;
  while (approval.status === "waiting") {
    if (Date.now() > Date.parse(approval.expiresAt)) {
      approval = { ...approval, status: "expired", decidedAt: new Date().toISOString() };
      writeJson(run.approvalFile, approval);
      break;
    }
    if (Date.now() >= until) break;
    await sleep(500);
    approval = run.approval() || approval;
  }

  if (approval.status === "waiting") {
    return { summary: "waiting for the human to press the red stone", text: waitingText(approval) };
  }
  if (approval.status === "refused") {
    run.state.status = "refused";
    run.state.done = true;
    return { summary: "the human refused. Nothing was minted", text: "The human refused. Nothing was minted and no money was spent. Do not call sign or minted again. Tell the founder in one sentence and stop." };
  }
  if (approval.status === "expired") {
    run.state.status = "expired";
    run.state.done = true;
    return { summary: "nobody pressed the red stone in time. Nothing was minted", text: "Nobody pressed the red stone in time. Nothing was minted and no money was spent. Do not call sign or minted again. Tell the founder in one sentence and stop." };
  }
  if (approval.status === "minting") {
    fail("a mint was started and did not report back. It is not tried again on its own: a human must look at the wallet first. Stop here.");
  }
  if (approval.status !== "approved") fail(`the approval file says "${approval.status}", which is not a state this tool knows. Stop here.`);

  // Approved by the human. The mint uses what the human saw: the name, ticker and first buy of the ask.
  if (approval.name !== run.state.lore.name || approval.ticker !== run.state.lore.ticker) {
    fail("refused: the name or ticker changed after the human approved.");
  }
  if (!(approval.firstBuySol >= 0 && approval.firstBuySol <= MAX_FIRST_BUY_SOL)) fail("refused: the approved first buy is out of range.");
  writeJson(run.approvalFile, { ...approval, status: "minting", mintStartedAt: new Date().toISOString() });
  run.state.status = "minting";
  run.save();

  const { name, ticker, pitch, story } = run.state.lore;
  const imageUrl = `${PUBLIC_BASE}/runs/${run.runId}/coin.jpg`;
  const res = parseMint(await runMint(mintArgv({ name, ticker, pitch, imageUrl, firstBuySol: approval.firstBuySol, send: true })));
  if (res.code !== 0 || !res.record || !res.record.sent || !res.record.signature) {
    writeJson(run.approvalFile, {
      ...approval, status: "failed", failedAt: new Date().toISOString(),
      error: res.errLine || (res.simFailed ? "simulation failed" : "the mint did not confirm"),
    });
    run.state.status = "running";
    const again = (approval.attempt || 1) < MAX_ASKS;
    fail(`the mint did not go through${res.errLine ? ` (${res.errLine})` : ""}. ` +
      (again ? "You may call sign once more: the human will be asked to press the red stone again." : "It failed twice. Stop here and tell the founder."));
  }

  const coin = coinFromRecord(res.record, approval.firstBuySol);
  run.state.coin = coin;
  run.state.status = "minted";
  writeJson(run.approvalFile, { ...approval, status: "minted", mintedAt: new Date().toISOString(), mint: coin.mint });
  // The file the coin's uri points to, kept in the run folder so the console can serve it.
  writeJson(path.join(run.dir, "metadata.json"), {
    name, symbol: ticker, description: pitch, image: imageUrl, story, createdOn: "the Oasis",
  });
  return {
    summary: `minted ${coin.mint} for ${coin.costSol} ${CHAIN.unit}`,
    text: `Minted on ${CHAIN.label}. Coin address: ${coin.mint}. It cost ${coin.costSol} ${CHAIN.unit} of test money ` +
      `(first buy ${coin.firstBuySol}). ${CHAIN.explorer}: ${coin.solscan}. Next: call minted with this address.`,
  };
}

// ---------- minted ----------
function toolMinted(run, args) {
  const coin = run.state.coin;
  if (!coin) {
    const a = run.approval();
    if (a && (a.status === "refused" || a.status === "expired")) fail("nothing was minted: the human did not approve. Do not call minted. Stop.");
    fail("nothing is minted yet. Call sign first, and wait until it says the coin is minted.");
  }
  if (typeof args.address === "string" && args.address.trim() && args.address.trim() !== coin.mint) {
    fail(`that is not the coin sign minted. The address is ${coin.mint}. Call minted again with it.`);
  }
  const file = path.join(run.dir, "index.html");
  if (!fs.existsSync(file)) fail("the page is gone. Call page, then minted again.");
  fs.writeFileSync(file, stamp(fs.readFileSync(file, "utf8"), coin));
  run.state.minted = { address: coin.mint, solscan: coin.solscan, at: new Date().toISOString() };
  run.state.status = "done";
  run.state.done = true;
  const pageUrl = `${CONSOLE_URL}/runs/${run.runId}/index.html`;
  return {
    summary: `page stamped with ${coin.mint}. The rite is done`,
    text: `Done. The coin address ${coin.mint} and its ${CHAIN.explorer} link are on the page. ` +
      `${CHAIN.explorer}: ${coin.solscan}. Page: ${pageUrl}. Summarise for the founder in two or three sentences and stop.`,
  };
}

// ---------- MCP ----------
const TOOLS = [
  {
    name: "picture",
    description: "Register the coin picture. First make ONE picture with image_gen, then call this with the full path of the file image_gen saved. The picture is copied into the run as coin.jpg. Only files image_gen saved are accepted.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Full path of the picture file that image_gen saved." } },
      additionalProperties: false,
    },
    run: toolPicture,
  },
  {
    name: "lore",
    description: "Set the coin's name, ticker, one-sentence pitch, story and page template. Call again to correct it, until sign has been called.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Coin name, at most 32 bytes." },
        ticker: { type: "string", description: "2 to 10 letters or digits, for example FARM." },
        pitch: { type: "string", description: "One sentence, at most 200 characters." },
        story: { type: "string", description: "The longer story for the coin page, 40 to 600 characters." },
        template: { type: "string", enum: TEMPLATES, description: "stone: dark and solemn. paper: light, like a printed page. neon: loud poster." },
      },
      required: ["name", "ticker", "pitch", "story", "template"],
      additionalProperties: false,
    },
    run: toolLore,
  },
  {
    name: "page",
    description: "Render the coin page (index.html) from the lore and the picture. Needs lore and picture first.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: toolPage,
  },
  {
    name: "sign",
    description: `Ask to mint the coin on ${CHAIN.label}${CHAIN.maxFirstBuy > 0 ? `, with an optional first buy (at most ${MAX_FIRST_BUY_SOL} ${CHAIN.unit})` : " (there is no first buy on this network; any firstBuySol is read as 0)"}. It does not mint by itself: a human must press the red stone. While the answer is "waiting", call sign again with the same arguments. It answers "minted" with the coin address, or says the human refused. Needs picture, lore and page first.`,
    inputSchema: {
      type: "object",
      properties: { firstBuySol: { type: "number", minimum: 0, maximum: 0.1, description: "SOL to buy of the new coin in the same transaction. 0 for none." } },
      additionalProperties: false,
    },
    run: toolSign,
  },
  {
    name: "minted",
    description: "After sign says the coin is minted: stamp the coin address and its explorer link into the page and finish the rite.",
    inputSchema: {
      type: "object",
      properties: { address: { type: "string", description: "The coin address sign returned." } },
      additionalProperties: false,
    },
    run: toolMinted,
  },
];

const server = new Server({ name: "rite", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

let busy = Promise.resolve(); // one tool at a time: they all write the same state.json

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = TOOLS.find((t) => t.name === req.params.name);
  if (!tool) return { isError: true, content: [{ type: "text", text: `error: there is no tool "${req.params.name}". The tools are picture, lore, page, sign, minted.` }] };
  const args = req.params.arguments && typeof req.params.arguments === "object" ? req.params.arguments : {};
  const job = busy.then(async () => {
    const started = Date.now();
    let run = null;
    try {
      run = openRun();
      const out = await tool.run(run, args);
      logEvent(run, tool.name, true, out.summary, Date.now() - started);
      return { content: [{ type: "text", text: out.text }] };
    } catch (e) {
      const known = e instanceof ToolError;
      const msg = known ? e.message : `the tool broke (${String(e?.message ?? e).slice(0, 200)}). You may try it once more.`;
      if (run) { try { logEvent(run, tool.name, false, msg.slice(0, 240), Date.now() - started); } catch {} }
      return { isError: true, content: [{ type: "text", text: `error: ${msg}` }] };
    }
  });
  busy = job.catch(() => {});
  return job;
});

await server.connect(new StdioServerTransport());
