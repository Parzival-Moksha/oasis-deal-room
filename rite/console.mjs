#!/usr/bin/env node
// The console of the rite: one page on this machine only (127.0.0.1).
//   node console.mjs          then open http://127.0.0.1:4788
// It shows the five stones lighting up, the picture, the tool log, and the red stone:
// the one place a human approves or refuses the spend. It can also start a rite.
// Plain Node, no packages.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  CONSOLE_PORT, ROOT, RUNS, RUN_ID, STONES,
  currentRun, listRuns, newRunId, readJson, runDir, sniffImage, writeJson,
} from "./lib.mjs";

const HOST = "127.0.0.1";
const ALLOWED_HOSTS = new Set([`127.0.0.1:${CONSOLE_PORT}`, `localhost:${CONSOLE_PORT}`]);
// The only files of a run folder that are ever served.
const SERVED = { "index.html": "text/html; charset=utf-8", "coin.jpg": null, "metadata.json": "application/json; charset=utf-8" };

let startingUntil = 0; // a rite was just started here and has not written its lock yet

function send(res, code, body, type = "application/json; charset=utf-8", extra = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extra,
  });
  res.end(data);
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function pickRun(wanted) {
  if (wanted && RUN_ID.test(wanted) && fs.existsSync(runDir(wanted))) return wanted;
  const live = currentRun();
  if (live && fs.existsSync(runDir(live.runId))) return live.runId;
  // The newest by its start time, not by its name: a run with a hand-made id must not hide the last real one.
  let best = null, bestAt = -Infinity;
  for (const r of listRuns()) {
    const at = Date.parse(readJson(path.join(RUNS, r, "state.json"))?.startedAt ?? "");
    if (Number.isFinite(at) && at >= bestAt) { best = r; bestAt = at; }
  }
  return best;
}

function snapshot(wanted) {
  const live = currentRun();
  const runId = pickRun(wanted);
  const out = {
    now: new Date().toISOString(),
    stones: STONES,
    busy: Boolean(live) || Date.now() < startingUntil,
    liveRun: live?.runId ?? null,
    runId,
    runs: listRuns().slice(-8).reverse(),
    state: null, approval: null, run: null, hasPicture: false, hasPage: false,
  };
  if (!runId) return out;
  const dir = runDir(runId);
  out.state = readJson(path.join(dir, "state.json"));
  out.approval = readJson(path.join(dir, "approval.json"));
  out.run = readJson(path.join(dir, "run.json"));
  out.hasPicture = fs.existsSync(path.join(dir, "coin.jpg"));
  out.hasPage = fs.existsSync(path.join(dir, "index.html"));
  out.live = live?.runId === runId;
  return out;
}

// Only a page served by this console may POST here: same host, same origin, and JSON
// (a form on another site cannot send JSON without a preflight, which is never answered).
function trustedPost(req) {
  if (!ALLOWED_HOSTS.has(String(req.headers.host))) return false;
  const origin = req.headers.origin;
  if (origin && !ALLOWED_HOSTS.has(String(origin).replace(/^http:\/\//, ""))) return false;
  if (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"])) return false;
  return /^application\/json\b/i.test(String(req.headers["content-type"] || ""));
}

async function handleDecide(req, res) {
  if (!trustedPost(req)) return send(res, 403, { error: "not from this console" });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: "bad request" }); }
  const decision = body?.decision === "approve" ? "approved" : body?.decision === "refuse" ? "refused" : null;
  if (!decision) return send(res, 400, { error: "decision must be approve or refuse" });
  const live = currentRun();
  if (!live || live.runId !== body.run) return send(res, 409, { error: "that rite is not running" });
  const file = path.join(runDir(live.runId), "approval.json");
  const approval = readJson(file);
  if (!approval || approval.status !== "waiting") return send(res, 409, { error: "nothing is waiting for approval" });
  // The press must be for the ask the human saw, not for a newer one with another price.
  if (body.askedAt !== approval.askedAt) return send(res, 409, { error: "the ask changed. Look again." });
  if (Date.now() > Date.parse(approval.expiresAt)) return send(res, 409, { error: "too late, the ask ran out" });
  writeJson(file, { ...approval, status: decision, decidedAt: new Date().toISOString(), decidedBy: "console" });
  console.log(`${new Date().toISOString()} ${live.runId} ${decision} (${approval.costSol} ${approval.unit || "SOL"})`);
  return send(res, 200, { ok: true, status: decision });
}

async function handleStart(req, res) {
  if (!trustedPost(req)) return send(res, 403, { error: "not from this console" });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: "bad request" }); }
  const idea = typeof body?.idea === "string" ? body.idea.replace(/\s+/g, " ").trim() : "";
  const len = [...idea].length;
  if (len < 8 || len > 400) return send(res, 400, { error: "Write the idea in one sentence (8 to 400 characters)." });
  if (currentRun() || Date.now() < startingUntil) return send(res, 409, { error: "A rite is already running. One at a time." });
  const runId = newRunId();
  startingUntil = Date.now() + 5000;
  const child = spawn(process.execPath, [path.join(ROOT, "rite.mjs"), "--run", runId, "--", idea], {
    cwd: ROOT, shell: false, windowsHide: true, stdio: "ignore",
  });
  child.on("error", (e) => console.log(`could not start the rite: ${e.message}`));
  child.unref();
  console.log(`${new Date().toISOString()} ${runId} started`);
  return send(res, 200, { ok: true, runId });
}

function serveRunFile(res, runId, name) {
  if (!RUN_ID.test(runId) || !Object.hasOwn(SERVED, name)) return send(res, 404, { error: "not found" });
  const dir = runDir(runId);
  const file = path.join(dir, name);
  if (path.dirname(file) !== dir || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: "not found" });
  const type = SERVED[name] ?? sniffImage(file) ?? "application/octet-stream";
  // The coin page is static: it may load its own picture and style, and run nothing.
  const csp = name === "index.html"
    ? { "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" }
    : {};
  return send(res, 200, fs.readFileSync(file), type, csp);
}

// The coin's metadata uri is <console>/meta/<mint>/metadata.json. Find the run that minted it.
function serveMeta(res, mint) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return send(res, 404, { error: "not found" });
  for (const runId of listRuns().reverse()) {
    const state = readJson(path.join(RUNS, runId, "state.json"));
    if (state?.coin?.mint === mint) return serveRunFile(res, runId, "metadata.json");
  }
  return send(res, 404, { error: "not found" });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!ALLOWED_HOSTS.has(String(req.headers.host))) return send(res, 403, { error: "wrong host" });
    const url = new URL(req.url, `http://${HOST}:${CONSOLE_PORT}`);
    const p = url.pathname;
    if (req.method === "POST" && p === "/api/decide") return await handleDecide(req, res);
    if (req.method === "POST" && p === "/api/start") return await handleStart(req, res);
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "method not allowed" });
    if (p === "/") {
      return send(res, 200, PAGE, "text/html; charset=utf-8", {
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
    }
    if (p === "/api/state") return send(res, 200, snapshot(url.searchParams.get("run")));
    let m = p.match(/^\/runs\/([^/]+)\/([^/]+)$/);
    if (m) return serveRunFile(res, m[1], m[2]);
    m = p.match(/^\/meta\/([^/]+)\/metadata\.json$/);
    if (m) return serveMeta(res, m[1]);
    return send(res, 404, { error: "not found" });
  } catch (e) {
    try { send(res, 500, { error: "the console broke" }); } catch {}
    console.log(`error: ${e?.message ?? e}`);
  }
});

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>The rite</title>
<style>
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#0b0a09;color:#ebe6dd;font:16px/1.5 system-ui,'Segoe UI',Arial,sans-serif}
.wrap{max-width:720px;margin:0 auto;padding:20px 16px 64px}
h1{font:600 22px/1.2 Georgia,serif;letter-spacing:.04em;margin:4px 0 2px}
.sub{color:#9a9287;font-size:14px;margin:0 0 18px}
.idea{font:italic 18px/1.4 Georgia,serif;color:#d8d0c3;margin:0 0 18px;overflow-wrap:anywhere}
.stones{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:0 0 18px}
.stone{background:#161412;border:1px solid #2b2723;border-radius:14px;padding:14px 4px 10px;text-align:center;transition:all .4s}
.stone .dot{width:26px;height:26px;border-radius:50%;margin:0 auto 8px;background:#2b2723;transition:all .4s}
.stone .nm{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#8d857a}
.stone.lit{border-color:#c9a24a}
.stone.lit .dot{background:#e6bd5a;box-shadow:0 0 18px #e6bd5a99}
.stone.lit .nm{color:#f0e3c0}
.stone.wait{border-color:#b3261e}
.stone.wait .dot{background:#d5352b;box-shadow:0 0 18px #d5352bcc;animation:pulse 1.2s infinite}
.stone.bad .dot{background:#5a544d}
.stone.bad{border-style:dashed}
@keyframes pulse{50%{transform:scale(.8);opacity:.6}}
.card{background:#141210;border:1px solid #26221e;border-radius:14px;padding:16px;margin:0 0 16px}
.card h2{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#9a9287;margin:0 0 10px;font-weight:600}
.coinrow{display:flex;gap:14px;align-items:center}
.coinrow img{width:112px;height:112px;object-fit:cover;border-radius:14px;border:1px solid #2b2723;flex:none;background:#1c1916}
.coinrow .name{font:600 22px/1.2 Georgia,serif;overflow-wrap:anywhere}
.coinrow .tick{font-family:ui-monospace,Consolas,monospace;color:#e6bd5a}
.coinrow .pitch{color:#bdb5a8;font-size:14px;margin-top:6px}
.red{background:#7d130d;border:2px solid #ff5a4d;border-radius:18px;padding:20px 16px;margin:0 0 16px;text-align:center}
.red .big{font-size:21px;font-weight:700;line-height:1.3;color:#fff}
.red .parts{margin:8px 0 4px;color:#ffd9d4}
.red .left{font-size:13px;color:#ffb3aa;margin-bottom:14px}
.btns{display:flex;gap:10px;flex-wrap:wrap}
button{font:inherit;font-weight:700;border:0;border-radius:12px;padding:16px 18px;cursor:pointer;min-height:54px}
button:disabled{opacity:.5;cursor:default}
.approve{flex:2 1 180px;background:#fff;color:#7d130d;font-size:18px}
.refuse{flex:1 1 110px;background:#3a0906;color:#ffd9d4;border:1px solid #ff5a4d}
.result .addr{font-family:ui-monospace,Consolas,monospace;font-size:14px;word-break:break-all;background:#0b0a09;border:1px solid #2b2723;border-radius:10px;padding:10px;margin:6px 0 12px}
.links{display:flex;gap:10px;flex-wrap:wrap}
a.btn{display:inline-block;background:#e6bd5a;color:#161412;text-decoration:none;font-weight:700;border-radius:12px;padding:12px 16px}
a.btn.ghost{background:transparent;color:#e6bd5a;border:1px solid #e6bd5a}
.note{color:#9a9287;font-size:13px;margin-top:10px}
.log{list-style:none;margin:0;padding:0;font-size:14px}
.log li{display:grid;grid-template-columns:auto auto 1fr;gap:8px;padding:7px 0;border-top:1px solid #211e1a;align-items:baseline}
.log li:first-child{border-top:0}
.log .t{color:#7d766c;font-family:ui-monospace,Consolas,monospace;font-size:12px}
.log .tool{font-family:ui-monospace,Consolas,monospace;color:#e6bd5a}
.log .bad .tool{color:#ff7a6e}
.log .s{color:#cfc7ba;overflow-wrap:anywhere}
.log .ms{color:#7d766c;font-size:12px}
.empty{color:#7d766c;font-size:14px}
textarea{width:100%;min-height:84px;background:#0b0a09;color:#ebe6dd;border:1px solid #2b2723;border-radius:12px;padding:12px;font:inherit;resize:vertical}
.start{width:100%;margin-top:10px;background:#e6bd5a;color:#161412}
.msg{min-height:20px;font-size:14px;color:#ffb3aa;margin-top:8px}
.status{display:inline-block;font-size:12px;letter-spacing:.06em;text-transform:uppercase;border:1px solid #3a352f;border-radius:999px;padding:3px 10px;color:#bdb5a8;margin-left:8px;vertical-align:middle}
.hide{display:none}
</style>
</head>
<body>
<div class="wrap">
  <h1>The rite <span id="status" class="status hide"></span></h1>
  <p class="sub">One sentence in, one coin out. A test network, test money only.</p>
  <p id="idea" class="idea hide"></p>

  <div id="stones" class="stones"></div>

  <div id="red" class="red hide">
    <div class="big" id="redBig"></div>
    <div class="parts" id="redParts"></div>
    <div class="left" id="redLeft"></div>
    <div class="btns">
      <button class="approve" id="approve">Press to approve</button>
      <button class="refuse" id="refuse">Refuse</button>
    </div>
    <div class="msg" id="redMsg"></div>
  </div>

  <div id="result" class="card result hide">
    <h2>The coin</h2>
    <div>Coin address</div>
    <div class="addr" id="addr"></div>
    <div class="links">
      <a class="btn" id="solscan" target="_blank" rel="noopener">See it on Solscan</a>
      <a class="btn ghost" id="pageLink" target="_blank" rel="noopener">Open the coin page</a>
    </div>
    <div class="note" id="cost"></div>
  </div>

  <div id="end" class="card hide"><div id="endText"></div></div>

  <div id="coin" class="card hide">
    <div class="coinrow">
      <img id="pic" alt="" class="hide">
      <div>
        <div class="name" id="name"></div>
        <div class="tick" id="tick"></div>
        <div class="pitch" id="pitch"></div>
      </div>
    </div>
    <div class="note hide" id="pageNote"><a id="draft" target="_blank" rel="noopener" style="color:#e6bd5a">Open the coin page</a></div>
  </div>

  <div class="card">
    <h2>What the agent did</h2>
    <ul class="log" id="log"></ul>
    <div class="empty" id="logEmpty">Nothing yet.</div>
  </div>

  <div class="card" id="startCard">
    <h2>Start a rite</h2>
    <textarea id="ideaBox" maxlength="400" placeholder="The idea in one sentence. For example: a marketplace where farmers in Nigeria sell directly to restaurants"></textarea>
    <button class="start" id="start">Start the rite</button>
    <div class="msg" id="startMsg"></div>
  </div>
</div>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var wanted = new URLSearchParams(location.search).get("run");
  var follow = !wanted;
  var last = null;
  var shownPic = "";

  function show(el, on) { el.classList.toggle("hide", !on); }
  function sol(n) { var v = Number(n); return v > 0 && v < 0.000001 ? "under 0.000001" : (Math.round(v * 1e6) / 1e6).toString(); }
  function clock(iso) { var d = new Date(iso); return d.toTimeString().slice(0, 8); }

  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); });
  }

  function render(d) {
    last = d;
    var st = d.state, ap = d.approval;
    var events = (st && st.events) || [];

    show($("idea"), Boolean(st));
    if (st) $("idea").textContent = "\\u201C" + st.idea + "\\u201D";
    var status = $("status");
    show(status, Boolean(st));
    if (st) status.textContent = d.live ? (st.status || "running") : (st.status === "running" ? "stopped" : st.status || "");

    // stones
    var waiting = Boolean(ap && ap.status === "waiting" && d.live);
    var html = "";
    d.stones.forEach(function (name) {
      var lit = events.some(function (e) { return e.tool === name && e.ok && !e.waiting; });
      if (name === "sign") lit = Boolean(st && st.coin);
      var cls = "stone";
      if (lit) cls += " lit";
      else if (name === "sign" && waiting) cls += " wait";
      else if (name === "sign" && ap && (ap.status === "refused" || ap.status === "expired")) cls += " bad";
      html += '<div class="' + cls + '"><div class="dot"></div><div class="nm">' + name + "</div></div>";
    });
    $("stones").innerHTML = html;

    // the red stone
    show($("red"), waiting);
    if (waiting) {
      $("redBig").textContent = "This spends " + sol(ap.costSol) + " " + (ap.unit || "SOL") + " of test money";
      $("redParts").textContent = sol(ap.createSol) + " to create the coin, " + sol(ap.firstBuySol) + " to buy. " + ap.name + " ($" + ap.ticker + ") on " + (ap.chain || "Solana devnet") + ".";
      var left = Math.max(0, Math.round((Date.parse(ap.expiresAt) - Date.parse(d.now)) / 1000));
      $("redLeft").textContent = left + " seconds left to decide" + (ap.walletSol != null ? ". The wallet holds " + sol(ap.walletSol) + " " + (ap.unit || "SOL") + "." : ".");
    }

    // coin card
    var lore = st && st.lore;
    show($("coin"), Boolean(lore || d.hasPicture));
    $("name").textContent = lore ? lore.name : "";
    $("tick").textContent = lore ? "$" + lore.ticker + " \\u00B7 " + lore.template : "";
    $("pitch").textContent = lore ? lore.pitch : "";
    show($("pic"), d.hasPicture);
    if (d.hasPicture) {
      var src = "/runs/" + d.runId + "/coin.jpg?v=" + encodeURIComponent((st.picture && st.picture.at) || "");
      if (src !== shownPic) { $("pic").src = src; shownPic = src; }
    }
    var coin = st && st.coin;
    show($("pageNote"), d.hasPage && !coin);
    if (d.hasPage) $("draft").href = "/runs/" + d.runId + "/index.html";

    // result
    show($("result"), Boolean(coin));
    if (coin) {
      $("addr").textContent = coin.mint;
      $("solscan").href = coin.solscan;
      $("pageLink").href = "/runs/" + d.runId + "/index.html";
      $("cost").textContent = "Spent " + sol(coin.costSol) + " " + (coin.unit || "SOL") + " of test money (first buy " + sol(coin.firstBuySol) + ")." +
        (st.minted ? " The address is stamped on the page." : " The page is not stamped yet.");
    }

    // endings without a coin
    var endText = "";
    if (st && !coin) {
      if (st.status === "refused") endText = "Refused. Nothing was minted and nothing was spent.";
      else if (st.status === "expired") endText = "Nobody pressed the red stone in time. Nothing was minted and nothing was spent.";
      else if (st.status === "stopped" || (!d.live && !st.done)) endText = "The rite stopped before a coin was minted. Nothing was spent.";
    }
    show($("end"), Boolean(endText));
    $("endText").textContent = endText;

    // log
    var log = $("log");
    log.textContent = "";
    events.forEach(function (e) {
      var li = document.createElement("li");
      if (!e.ok) li.className = "bad";
      var t = document.createElement("span"); t.className = "t"; t.textContent = clock(e.time);
      var tool = document.createElement("span"); tool.className = "tool"; tool.textContent = e.tool + (e.ok ? "" : " \\u2717");
      var s = document.createElement("span"); s.className = "s"; s.textContent = e.summary + (e.polls ? " (asked " + e.polls + " times)" : "");
      var ms = document.createElement("span"); ms.className = "ms"; ms.textContent = " " + (Math.round((e.ms || 0) / 100) / 10) + " s";
      s.appendChild(ms);
      li.appendChild(t); li.appendChild(tool); li.appendChild(s);
      log.appendChild(li);
    });
    show($("logEmpty"), events.length === 0);
    if (st && d.run && d.run.finalText && !d.live) {
      var li = document.createElement("li");
      var t = document.createElement("span"); t.className = "t"; t.textContent = d.run.endedAt ? clock(d.run.endedAt) : "";
      var tool = document.createElement("span"); tool.className = "tool"; tool.textContent = "grok";
      var s = document.createElement("span"); s.className = "s"; s.textContent = d.run.finalText;
      li.appendChild(t); li.appendChild(tool); li.appendChild(s);
      log.appendChild(li);
    }

    // start box
    $("start").disabled = d.busy;
    $("start").textContent = d.busy ? "A rite is running" : "Start the rite";
  }

  function tick() {
    var q = !follow && wanted ? "?run=" + encodeURIComponent(wanted) : "";
    fetch("/api/state" + q).then(function (r) { return r.json(); }).then(render).catch(function () {});
  }

  function decide(decision) {
    if (!last || !last.approval) return;
    $("approve").disabled = true; $("refuse").disabled = true;
    $("redMsg").textContent = "";
    post("/api/decide", { run: last.runId, decision: decision, askedAt: last.approval.askedAt }).then(function (r) {
      if (!r.ok) $("redMsg").textContent = r.body.error || "That did not work.";
      $("approve").disabled = false; $("refuse").disabled = false;
      tick();
    }).catch(function () {
      $("redMsg").textContent = "The console did not answer.";
      $("approve").disabled = false; $("refuse").disabled = false;
    });
  }
  $("approve").addEventListener("click", function () { decide("approve"); });
  $("refuse").addEventListener("click", function () { decide("refuse"); });

  $("start").addEventListener("click", function () {
    var idea = $("ideaBox").value.trim();
    $("startMsg").textContent = "";
    $("start").disabled = true;
    post("/api/start", { idea: idea }).then(function (r) {
      if (!r.ok) { $("startMsg").textContent = r.body.error || "That did not work."; $("start").disabled = false; return; }
      follow = true; wanted = null; shownPic = "";
      history.replaceState(null, "", "/");
      $("ideaBox").value = "";
      tick();
    }).catch(function () { $("startMsg").textContent = "The console did not answer."; $("start").disabled = false; });
  });

  tick();
  setInterval(tick, 1000);
})();
</script>
</body>
</html>
`;

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE"
    ? `error: port ${CONSOLE_PORT} is taken. Is the console already running? Or set RITE_PORT to another port.`
    : `error: ${e.message}`);
  process.exit(1);
});
server.listen(CONSOLE_PORT, HOST, () => {
  fs.mkdirSync(RUNS, { recursive: true });
  console.log(`the console of the rite: http://${HOST}:${CONSOLE_PORT}`);
});
