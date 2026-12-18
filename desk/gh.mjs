// Runs the GitHub CLI (`gh`) with an argument array, never through a shell.
// The desk uses whatever account `gh` is signed in to; it never reads a token itself.
import { spawn } from "node:child_process";

// A venue's network drops a connection now and then. A call that only reads is safe to ask again,
// so it is tried up to three times; a call that writes is never repeated here (it may have arrived).
const READS = (args) => args[1] === "list" || args[1] === "view" || (args[0] === "api" && !args.includes("-X"));
const DROPPED = /unexpected EOF|EOF$|connection reset|connection refused|timeout|TLS handshake|dial tcp|no such host|could not resolve|HTTP 50[234]/i;

export async function gh(args, opts) {
  for (let attempt = 1; ; attempt++) {
    try { return await ghOnce(args, opts); }
    catch (e) {
      if (attempt >= 3 || !READS(args) || !DROPPED.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
}

function ghOnce(args, { input = null, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`gh could not start: ${e.message}`)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(err || out).trim().split(/\r?\n/)[0].slice(0, 240)}`));
    });
    if (input !== null) child.stdin.write(input);
    child.stdin.end();
  });
}

export async function ghJson(args, opts) {
  const out = await gh(args, opts);
  return out.trim() ? JSON.parse(out) : null;
}
