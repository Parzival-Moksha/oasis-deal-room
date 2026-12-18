// Runs the GitHub CLI (`gh`) with an argument array, never through a shell.
// The desk uses whatever account `gh` is signed in to; it never reads a token itself.
import { spawn } from "node:child_process";

export function gh(args, { input = null, timeoutMs = 30_000 } = {}) {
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
