#!/usr/bin/env node
// The project desk as tools for a coding agent (MCP over stdio). With these an agent runs the client
// project without a terminal: it reads what the client wrote, answers, opens and moves tasks, and
// drafts an offer.
//
// What an agent cannot do here, on purpose: approve an offer. There is no tool for it. An offer is
// decided by a person standing on a stone in the room (sync.mjs reads the host's body, nothing else).
//   DESK_AGENT=Name        the name written on what this agent does
//   DESK_REPO=owner/name   the project's repository (empty: the local rehearsal file)
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { coinPlan, latestRite, requestRite, riteRunning } from "./coin.mjs";
import { openStore } from "./store.mjs";

const WHO = (process.env.DESK_AGENT || "agent").replace(/\s+/g, " ").trim().slice(0, 40);
const store = openStore();

class ToolError extends Error {}
const fail = (m) => { throw new ToolError(m); };
function line(v, what, min, max) {
  if (typeof v !== "string") fail(`${what} is missing. Give it as text.`);
  const s = v.replace(/\s+/g, " ").trim();
  if (s.length < min) fail(`${what} is too short (at least ${min} characters).`);
  if (s.length > max) fail(`${what} is too long (at most ${max} characters).`);
  return s;
}
function block(v, what, min, max) {
  if (typeof v !== "string") fail(`${what} is missing. Give it as text.`);
  const s = v.replace(/\r/g, "").trim();
  if (s.length < min) fail(`${what} is too short (at least ${min} characters).`);
  if (s.length > max) fail(`${what} is too long (at most ${max} characters).`);
  return s;
}
function number(v, what) {
  const n = typeof v === "string" ? Number(v.replace(/^#/, "")) : v;
  if (!Number.isInteger(n) || n <= 0) fail(`${what} must be the number shown on the board, for example 12.`);
  return n;
}

const TOOLS = [
  {
    name: "board",
    description: "Read the whole project: client messages, tasks with their stage (todo, wip, done) and who works on each, and offers with their status. Call this first, and again whenever you need to know where things stand.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const s = await store.snapshot();
      const lines = [`Project kept at: ${s.source}`, "", "CLIENT MESSAGES"];
      if (!s.messages.length) lines.push("  none");
      for (const m of s.messages) lines.push(`  #${m.id} from ${m.from} [${m.answered ? "answered" : "waits for an answer"}] ${m.title}\n      ${m.text.replace(/\s+/g, " ").slice(0, 600)}`);
      lines.push("", "TASKS");
      if (!s.tasks.length) lines.push("  none");
      for (const t of s.tasks) lines.push(`  #${t.id} [${t.status}] ${t.title}${t.who ? ` (${t.who})` : ""}`);
      lines.push("", "OFFERS");
      if (!s.offers.length) lines.push("  none");
      for (const o of s.offers) lines.push(`  #${o.id} [${o.status === "waiting" ? "waits for a person to approve" : o.status}] ${o.title} · ${o.amount ?? "price to be agreed"}`);
      return lines.join("\n");
    },
  },
  {
    name: "reply_to_client",
    description: "Answer one client message. The client reads the answer under their message.",
    inputSchema: {
      type: "object",
      properties: { message: { type: "number", description: "The number of the client message." }, text: { type: "string", description: "Your answer, 10 to 2000 characters, written for the client." } },
      required: ["message", "text"], additionalProperties: false,
    },
    async run(a) {
      const id = number(a.message, "message");
      await store.replyMessage(id, block(a.text, "text", 10, 2000), WHO);
      return `Answered client message #${id}.`;
    },
  },
  {
    name: "open_task",
    description: "Add a task to the board in the stage todo.",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string", description: "What is to be done, 5 to 80 characters." }, text: { type: "string", description: "Details, optional." } },
      required: ["title"], additionalProperties: false,
    },
    async run(a) {
      const r = await store.openTask({ title: line(a.title, "title", 5, 80), text: typeof a.text === "string" ? a.text.slice(0, 2000) : "", who: WHO });
      return `Task #${r.id} opened in todo.`;
    },
  },
  {
    name: "claim_task",
    description: "Take a task: it moves to wip with your name on it. Claim a task before you work on it.",
    inputSchema: { type: "object", properties: { task: { type: "number", description: "The task number." } }, required: ["task"], additionalProperties: false },
    async run(a) {
      const id = number(a.task, "task");
      await store.claimTask(id, WHO);
      return `Task #${id} is yours (${WHO}), now in wip.`;
    },
  },
  {
    name: "finish_task",
    description: "Mark a task done, with one or two sentences on what was delivered.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "number", description: "The task number." }, note: { type: "string", description: "What was delivered, 5 to 600 characters." } },
      required: ["task", "note"], additionalProperties: false,
    },
    async run(a) {
      const id = number(a.task, "task");
      await store.finishTask(id, WHO, block(a.note, "note", 5, 600));
      return `Task #${id} is done.`;
    },
  },
  {
    name: "draft_offer",
    description: "Draft an offer for the client: a title, a price and what is delivered. It does not go out by itself: a person must approve it in the room. You cannot approve it. Call board later to see whether it was approved or refused.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The offer in a few words, 8 to 80 characters." },
        price: { type: "string", description: "The price with its currency, for example 600 USDC, fixed." },
        text: { type: "string", description: "What is delivered and when, 40 to 1500 characters, plain text." },
      },
      required: ["title", "price", "text"], additionalProperties: false,
    },
    async run(a) {
      const s = await store.snapshot();
      if (s.offers.filter((o) => o.status === "waiting").length >= 2) fail("two offers already wait for a person. Wait until one is decided.");
      const r = await store.draftOffer({ title: line(a.title, "title", 8, 80), amount: line(a.price, "price", 2, 60), text: block(a.text, "text", 40, 1500), who: WHO });
      return `Offer #${r.id} drafted. It waits for a person to approve it in the room. You cannot approve it yourself.`;
    },
  },
  {
    name: "start_coin_rite",
    description: "Start the making of the client's coin from one sentence that describes the client's venture. Only works once an offer is approved. A second agent then chooses name and ticker, makes the picture and the launch page, and asks to mint on Solana devnet. It stops at the red stone: a person must approve the spend, you cannot. This tool returns at once; call coin_status in a later round.",
    inputSchema: {
      type: "object",
      properties: { idea: { type: "string", description: "The client's venture in one sentence, 8 to 400 characters, in your own words." } },
      required: ["idea"], additionalProperties: false,
    },
    async run(a) {
      const idea = line(a.idea, "idea", 8, 400);
      const s = await store.snapshot();
      if (!s.offers.some((o) => o.status === "approved")) fail("no offer is approved yet. The coin is only made after a person approved an offer.");
      if (riteRunning()) fail("a coin rite is already running. Call coin_status.");
      const last = latestRite();
      const plan = coinPlan(s.offers, last);
      const offer = plan.owed ?? plan.retry;
      if (!offer) fail(last?.coin ? `every approved offer has its coin. The last one: ${last.name} ($${last.ticker}), ${last.coin}. Call coin_status.` : "no approved offer is owed a coin. Call coin_status.");
      const r = requestRite(idea, WHO, offer.id);
      return `The coin rite for offer #${offer.id} has started (${r.runId}). In about a minute it waits for a person at the red stone. Leave your task in wip and end this round; you are woken when the coin exists.`;
    },
  },
  {
    name: "coin_status",
    description: "Read how the coin rite stands: running, waiting for a person at the red stone, minted (with the coin address, its explorer link and the launch page), refused or expired.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const r = latestRite();
      const s = await store.snapshot();
      const plan = coinPlan(s.offers, r);
      if (plan.owed) {
        return `Offer #${plan.owed.id} ("${plan.owed.title}") is approved and has no coin yet: no rite was started for it yet.` +
          (r?.coin ? `\n(An earlier offer, #${r.offerId ?? "?"}, already has its coin, ${r.name}. That one is finished; leave it.)` : "");
      }
      if (!r) return "No coin rite was started yet.";
      const lines = [`Rite ${r.runId}${r.offerId ? ` for offer #${r.offerId}` : ""}: ${r.status}${r.live ? " (running now)" : ""}.`];
      if (r.name) lines.push(`Coin: ${r.name} ($${r.ticker}).`);
      if (r.status === "waiting") lines.push("It waits for a person to press the red stone. You cannot press it.");
      if (r.coin) lines.push(`Coin address: ${r.coin}`, `Explorer: ${r.solscan}`, `Launch page: ${r.page}`);
      if (["refused", "expired", "stopped"].includes(r.status) && !r.coin) lines.push("No coin was minted and nothing was spent. A new rite may be started if the team still wants the coin.");
      return lines.join("\n");
    },
  },
];

const server = new Server({ name: "desk", version: "0.1.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));
let busy = Promise.resolve(); // one tool at a time: they write the same project
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = TOOLS.find((t) => t.name === req.params.name);
  if (!tool) return { isError: true, content: [{ type: "text", text: `error: there is no tool "${req.params.name}".` }] };
  const args = req.params.arguments && typeof req.params.arguments === "object" ? req.params.arguments : {};
  const job = busy.then(async () => {
    try {
      return { content: [{ type: "text", text: await tool.run(args) }] };
    } catch (e) {
      const msg = e instanceof ToolError ? e.message : `the desk could not do that (${String(e?.message ?? e).slice(0, 240)}). You may try once more.`;
      return { isError: true, content: [{ type: "text", text: `error: ${msg}` }] };
    }
  });
  busy = job.catch(() => {});
  return job;
});
await server.connect(new StdioServerTransport());
