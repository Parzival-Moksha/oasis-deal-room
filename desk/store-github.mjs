// The project lives in one GitHub repository. The desk reads and writes it; the room only mirrors it.
//   task            an issue with the label `task`; its stage is the label `todo`, `wip` or `done`
//   client message  an issue with the label `message`; `answered` once somebody replied
//   offer           a pull request from a branch named offer/...; merged = approved by a person,
//                   closed without merge = refused
// Agents all act through one GitHub sign-in, so who did what is kept in labels named `agent:<name>`.
import { gh, ghJson } from "./gh.mjs";

const LABELS = {
  task: "5b6472", todo: "3b6fb6", wip: "d39a1c", done: "2e9d5b",
  message: "8a4fd3", answered: "6b7280", offer: "c0392b",
};
const clean = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const agentLabel = (who) => `agent:${clean(who, 24).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-") || "someone"}`;

export function githubStore(repo) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error("the repository must be written as owner/name");
  const R = ["-R", repo];
  const known = new Set();

  async function ensureLabel(name, color = "444c56") {
    if (known.has(name)) return;
    await gh(["label", "create", name, ...R, "--color", color, "--force"]);
    known.add(name);
  }
  async function ensureLabels(names) {
    for (const n of names) await ensureLabel(n, LABELS[n]);
  }
  const names = (issue) => (issue.labels ?? []).map((l) => l.name);
  const whoOf = (issue) => {
    const a = names(issue).find((n) => n.startsWith("agent:"));
    return a ? a.slice(6) : (issue.assignees?.[0]?.login ?? null);
  };

  async function snapshot() {
    const [issues, pulls] = await Promise.all([
      ghJson(["issue", "list", ...R, "--state", "all", "--limit", "100", "--search", "-label:archived",
        "--json", "number,title,body,labels,assignees,state,author,comments,updatedAt,url"]),
      ghJson(["pr", "list", ...R, "--state", "all", "--limit", "40", "--search", "-label:archived",
        "--json", "number,title,body,state,headRefName,mergedAt,updatedAt,url,labels"]),
    ]);
    const tasks = [], messages = [];
    for (const i of issues ?? []) {
      const l = names(i);
      if (l.includes("archived")) continue; // put away by a new take; still on GitHub
      if (l.includes("task")) {
        const status = i.state === "CLOSED" || l.includes("done") ? "done" : l.includes("wip") ? "wip" : "todo";
        tasks.push({ id: i.number, title: i.title, status, who: whoOf(i), url: i.url, updatedAt: i.updatedAt });
      } else if (l.includes("message")) {
        const from = (i.body?.match(/^From:\s*(.+)$/m)?.[1] ?? i.author?.login ?? "client").trim();
        const text = (i.body ?? "").replace(/^From:.*$/m, "").trim();
        messages.push({
          id: i.number, from, title: i.title, text,
          answered: l.includes("answered") || (i.comments?.length ?? 0) > 0, url: i.url, updatedAt: i.updatedAt,
        });
      }
    }
    const offers = (pulls ?? []).filter((p) => p.headRefName?.startsWith("offer/") && !names(p).includes("archived")).map((p) => ({
      id: p.number, title: p.title,
      text: (p.body ?? "").trim(),
      amount: p.body?.match(/^Price:\s*(.+)$/m)?.[1]?.trim() ?? null,
      who: (p.labels ?? []).map((x) => x.name).find((n) => n.startsWith("agent:"))?.slice(6) ?? null,
      status: p.state === "MERGED" ? "approved" : p.state === "CLOSED" ? "refused" : "waiting",
      url: p.url, updatedAt: p.updatedAt,
    }));
    const byId = (a, b) => a.id - b.id;
    return { source: `github.com/${repo}`, tasks: tasks.sort(byId), messages: messages.sort(byId), offers: offers.sort(byId) };
  }

  const numberFromUrl = (out) => Number(out.trim().split("/").pop());

  async function addMessage({ from, title, text }) {
    await ensureLabels(["message"]);
    const out = await gh(["issue", "create", ...R, "--title", clean(title, 120), "--label", "message",
      "--body", `From: ${clean(from, 60)}\n\n${String(text ?? "").trim().slice(0, 4000)}`]);
    return { id: numberFromUrl(out) };
  }

  async function replyMessage(id, text, who) {
    await ensureLabels(["answered"]);
    await gh(["issue", "comment", String(id), ...R, "--body", `${String(text).trim().slice(0, 4000)}\n\n(written by the agent ${clean(who, 40)})`]);
    await gh(["issue", "edit", String(id), ...R, "--add-label", "answered"]);
    return { id };
  }

  async function openTask({ title, text, who }) {
    await ensureLabels(["task", "todo"]);
    const out = await gh(["issue", "create", ...R, "--title", clean(title, 120), "--label", "task,todo",
      "--body", `${String(text ?? "").trim().slice(0, 4000)}\n\n(opened by ${clean(who, 40) || "the desk"})`]);
    return { id: numberFromUrl(out) };
  }

  async function claimTask(id, who) {
    const label = agentLabel(who);
    await ensureLabels(["wip"]);
    await ensureLabel(label);
    await gh(["issue", "edit", String(id), ...R, "--add-label", `wip,${label}`, "--remove-label", "todo"]);
    return { id };
  }

  async function finishTask(id, who, note) {
    await ensureLabels(["done"]);
    await gh(["issue", "edit", String(id), ...R, "--add-label", "done", "--remove-label", "wip,todo"]);
    await gh(["issue", "close", String(id), ...R, "--comment",
      `${String(note ?? "Done.").trim().slice(0, 2000)}\n\n(finished by ${clean(who, 40)})`]);
    return { id };
  }

  // An offer is a file on its own branch plus a pull request. Nothing reaches main until a person approves.
  async function draftOffer({ title, text, amount, who }) {
    await ensureLabels(["offer"]);
    const label = agentLabel(who);
    await ensureLabel(label);
    const info = await ghJson(["api", `repos/${repo}`]);
    const base = info.default_branch;
    const head = await ghJson(["api", `repos/${repo}/git/ref/heads/${base}`]);
    const slug = clean(title, 40).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "offer";
    const branch = `offer/${slug}-${Date.now().toString(36)}`;
    await gh(["api", "-X", "POST", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${head.object.sha}`]);
    const body = `# ${clean(title, 120)}\n\nPrice: ${clean(amount, 60) || "to be agreed"}\n\n${String(text ?? "").trim()}\n`;
    await gh(["api", "-X", "PUT", `repos/${repo}/contents/offers/${branch.slice(6)}.md`,
      "-f", `message=Offer: ${clean(title, 80)}`, "-f", `content=${Buffer.from(body).toString("base64")}`, "-f", `branch=${branch}`]);
    const out = await gh(["pr", "create", ...R, "--head", branch, "--base", base, "--title", clean(title, 120),
      "--label", `offer,${label}`,
      "--body", `Price: ${clean(amount, 60) || "to be agreed"}\n\n${String(text ?? "").trim().slice(0, 4000)}\n\nDrafted by the agent ${clean(who, 40)}. It waits for a person to approve it in the room.`]);
    return { id: numberFromUrl(out) };
  }

  async function decideOffer(id, decision, by) {
    const line = `${decision === "approved" ? "Approved" : "Refused"} in the room by ${clean(by, 40) || "a person"}, standing on the stone.`;
    await gh(["pr", "comment", String(id), ...R, "--body", line]);
    if (decision === "approved") await gh(["pr", "merge", String(id), ...R, "--squash", "--delete-branch"]);
    else await gh(["pr", "close", String(id), ...R, "--delete-branch"]);
    return { id, status: decision };
  }

  // A new take: every card on the boards is put away. Nothing is deleted: each issue and pull request
  // gets the label `archived` (the boards skip those) and what was still open is closed.
  async function archiveAll() {
    await ensureLabel("archived", "30363d");
    const [issues, pulls] = await Promise.all([
      ghJson(["issue", "list", ...R, "--state", "all", "--limit", "100", "--search", "-label:archived", "--json", "number,labels,state"]),
      ghJson(["pr", "list", ...R, "--state", "all", "--limit", "40", "--search", "-label:archived", "--json", "number,labels,state,headRefName"]),
    ]);
    const cards = [
      ...(issues ?? []).filter((i) => names(i).includes("task") || names(i).includes("message")),
      ...(pulls ?? []).filter((p) => p.headRefName?.startsWith("offer/")),
    ].filter((x) => !names(x).includes("archived"));
    // A pull request is an issue too on GitHub, so one pair of calls puts either away.
    const putAway = async (x) => {
      await gh(["api", "-X", "POST", `repos/${repo}/issues/${x.number}/labels`, "-f", "labels[]=archived"]);
      if (x.state === "OPEN") await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${x.number}`, "-f", "state=closed"]);
    };
    for (let i = 0; i < cards.length; i += 8) await Promise.all(cards.slice(i, i + 8).map(putAway));
    return { archived: cards.length };
  }

  return { kind: "github", repo, snapshot, addMessage, replyMessage, openTask, claimTask, finishTask, draftOffer, decideOffer, archiveAll };
}
