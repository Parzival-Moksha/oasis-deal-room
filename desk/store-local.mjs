// The same project desk kept in one JSON file on this machine. Used when no repository is set
// (DESK_REPO empty): for a rehearsal, and as the fallback when the venue's network is down.
import fs from "node:fs";
import path from "node:path";

const clean = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function localStore(file) {
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { return { next: 1, tasks: [], messages: [], offers: [] }; }
  };
  const write = (d) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
    fs.renameSync(tmp, file);
  };
  const now = () => new Date().toISOString();
  const find = (list, id, what) => {
    const item = list.find((x) => x.id === Number(id));
    if (!item) throw new Error(`there is no ${what} number ${id}.`);
    return item;
  };

  return {
    kind: "local",
    async snapshot() {
      const d = read();
      return { source: "this machine (no repository set)", tasks: d.tasks, messages: d.messages, offers: d.offers };
    },
    async addMessage({ from, title, text }) {
      const d = read();
      const m = { id: d.next++, from: clean(from, 60) || "client", title: clean(title, 120), text: String(text ?? "").trim(), answered: false, updatedAt: now() };
      d.messages.push(m); write(d); return { id: m.id };
    },
    async replyMessage(id, text, who) {
      const d = read();
      const m = find(d.messages, id, "client message");
      m.answered = true; m.reply = { text: String(text).trim(), who: clean(who, 40) }; m.updatedAt = now();
      write(d); return { id: m.id };
    },
    async openTask({ title, text, who }) {
      const d = read();
      const t = { id: d.next++, title: clean(title, 120), text: String(text ?? "").trim(), status: "todo", who: null, openedBy: clean(who, 40), updatedAt: now() };
      d.tasks.push(t); write(d); return { id: t.id };
    },
    async claimTask(id, who) {
      const d = read();
      const t = find(d.tasks, id, "task");
      t.status = "wip"; t.who = clean(who, 40); t.updatedAt = now();
      write(d); return { id: t.id };
    },
    async finishTask(id, who, note) {
      const d = read();
      const t = find(d.tasks, id, "task");
      t.status = "done"; t.who = clean(who, 40) || t.who; t.note = String(note ?? "").trim(); t.updatedAt = now();
      write(d); return { id: t.id };
    },
    async draftOffer({ title, text, amount, who }) {
      const d = read();
      const o = { id: d.next++, title: clean(title, 120), text: String(text ?? "").trim(), amount: clean(amount, 60) || null, who: clean(who, 40), status: "waiting", updatedAt: now() };
      d.offers.push(o); write(d); return { id: o.id };
    },
    async archiveAll() {
      const d = read();
      const archived = d.tasks.length + d.messages.length + d.offers.length;
      write({ next: d.next, tasks: [], messages: [], offers: [] });
      return { archived };
    },
    async decideOffer(id, decision, by) {
      const d = read();
      const o = find(d.offers, id, "offer");
      if (o.status !== "waiting") throw new Error(`offer ${id} is already ${o.status}.`);
      o.status = decision; o.decidedBy = clean(by, 40); o.updatedAt = now();
      write(d); return { id: o.id, status: o.status };
    },
  };
}
