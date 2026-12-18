// A very small client for the world tools of the Oasis running on this machine (MCP over HTTP).
// The desk only uses tools whose results cross into an online room: crafted scenes made of plain
// shapes and text. No browser windows, no buttons, no links.
const URL_DEFAULT = "http://127.0.0.1:4516/api/mcp/oasis";

export function oasisClient(url = process.env.OASIS_MCP_URL || URL_DEFAULT) {
  let session = null;
  let nextId = 1;

  async function post(body, withSession = true) {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (withSession && session) headers["mcp-session-id"] = session;
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const sid = res.headers.get("mcp-session-id");
    if (sid) session = sid;
    const text = await res.text();
    if (!res.ok) throw new Error(`the Oasis answered ${res.status}: ${text.slice(0, 200)}`);
    if (!text.trim()) return null;
    if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
      const data = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).pop();
      return data ? JSON.parse(data) : null;
    }
    return JSON.parse(text);
  }

  async function connect() {
    session = null;
    await post({
      jsonrpc: "2.0", id: nextId++, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "deal-room-desk", version: "0.1.0" } },
    }, false);
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  // Calls one world tool and returns its `data`. Throws with the tool's own message when it says no.
  async function call(name, args = {}, retry = true) {
    if (!session) await connect();
    let reply;
    try {
      reply = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
    } catch (e) {
      if (!retry) throw e;
      session = null; // the Oasis restarted: one new session, one more try
      return call(name, args, false);
    }
    if (reply?.error) throw new Error(`${name}: ${reply.error.message}`);
    const text = (reply?.result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("");
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error(`${name}: unreadable answer (${text.slice(0, 120)})`); }
    if (parsed.ok === false) throw new Error(`${name}: ${parsed.message || parsed.error || "refused"}`);
    return parsed.data ?? parsed;
  }

  return { call };
}
