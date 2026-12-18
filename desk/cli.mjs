#!/usr/bin/env node
// For tests and for seeding a rehearsal. People and agents do not need it: agents use tools-server.mjs,
// people use GitHub and the room.
//   node cli.mjs show
//   node cli.mjs message "<from>" "<title>" "<text>"
//   node cli.mjs task "<title>"            node cli.mjs claim <id> <who>      node cli.mjs done <id> <who> ["note"]
//   node cli.mjs offer "<title>" "<price>" "<text>" [who]
import { openStore } from "./store.mjs";

const [cmd, ...a] = process.argv.slice(2);
const store = openStore();
const run = {
  show: async () => store.snapshot(),
  message: async () => store.addMessage({ from: a[0], title: a[1], text: a[2] }),
  task: async () => store.openTask({ title: a[0], text: a[1] ?? "", who: "cli" }),
  claim: async () => store.claimTask(Number(a[0]), a[1]),
  done: async () => store.finishTask(Number(a[0]), a[1], a[2]),
  offer: async () => store.draftOffer({ title: a[0], amount: a[1], text: a[2], who: a[3] ?? "cli" }),
}[cmd];
if (!run) { console.error("commands: show, message, task, claim, done, offer"); process.exit(1); }
try { console.log(JSON.stringify(await run(), null, 2)); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
