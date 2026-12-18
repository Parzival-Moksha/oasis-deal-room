// Turns the state of the project into three boards for the room: client messages, tasks, offers.
// Pure: state in, plain shapes and text out. Each board is one crafted scene; text faces +z.
// The room is laid out along x, all boards at z = 0 of the desk's origin, the people standing at +z.

export const BOARD_W = 6.2;
export const BOARD_H = 3.5;
export const SPACING = 7.4;
// Where a person stands to approve or refuse the offer that waits, relative to the offers board.
export const STONE_APPROVE = [-1.3, 0, 3.2];
export const STONE_REFUSE = [1.3, 0, 3.2];
export const STONE_RADIUS = 0.75;

const INK = "#f3ecdc", DIM = "#98a1ae", PANEL = "#14161b", GOLD = "#e6bd5a";

function clip(s, max) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return [...t].length > max ? [...t].slice(0, max - 1).join("").trimEnd() + "…" : t;
}

// Splits a text into at most `lines` lines of at most `max` characters, on word edges.
export function wrap(s, max, lines) {
  const words = String(s ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const out = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= max) cur += " " + w;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  if (out.length > lines) {
    const kept = out.slice(0, lines);
    kept[lines - 1] = clip(kept[lines - 1] + " " + out.slice(lines).join(" "), max);
    return kept;
  }
  return out.map((l) => clip(l, max));
}

const box = (x, y, z, w, h, d, color, extra = {}) => ({ type: "box", position: [x, y, z], scale: [w, h, d], color, roughness: 0.85, ...extra });
const text = (x, y, z, str, size, color = INK) => ({ type: "text", position: [x, y, z], scale: [1, 1, 1], color, text: String(str), fontSize: size });

function frame(title, subtitle, accent) {
  const top = BOARD_H + 0.35;
  return [
    box(0, 0.35 + BOARD_H / 2, 0, BOARD_W, BOARD_H, 0.14, PANEL),
    box(0, top + 0.1, 0, BOARD_W + 0.2, 0.16, 0.2, accent, { roughness: 0.4, metalness: 0.3 }),
    box(-BOARD_W / 2 + 0.2, 0.175, 0, 0.22, 0.35, 0.22, "#2a2d34"),
    box(BOARD_W / 2 - 0.2, 0.175, 0, 0.22, 0.35, 0.22, "#2a2d34"),
    text(0, top - 0.32, 0.09, title, 0.36, accent),
    text(0, top - 0.66, 0.09, clip(subtitle, 60), 0.12, DIM),
  ];
}

function emptyLine(str) {
  return text(0, 0.35 + BOARD_H / 2 - 0.2, 0.09, str, 0.16, DIM);
}

export function messagesBoard(state) {
  const objects = frame("CLIENT", "what the client wrote to us", "#b27cf0");
  // Unanswered first, newest first.
  const list = [...state.messages].sort((a, b) => (a.answered - b.answered) || (b.id - a.id)).slice(0, 4);
  if (!list.length) objects.push(emptyLine("No message from the client yet."));
  list.forEach((m, i) => {
    const y = BOARD_H - 0.72 - i * 0.68;
    const dim = m.answered;
    objects.push(box(0, y, 0.085, BOARD_W - 0.5, 0.58, 0.05, dim ? "#23262d" : "#3a2a55", { rotation: [0, 0, i % 2 ? 0.004 : -0.004] }));
    objects.push(text(0, y + 0.15, 0.13, clip(`#${m.id}  ${m.from}: ${m.title}`, 52), 0.14, dim ? DIM : INK));
    objects.push(text(0, y - 0.03, 0.13, clip(m.text, 70), 0.1, dim ? "#6f7785" : "#d6c9ef"));
    objects.push(text(0, y - 0.19, 0.13, dim ? "answered" : "waits for an answer", 0.09, dim ? "#5fbf86" : "#ffb86b"));
  });
  return { key: "messages", name: "Deal room: client messages", offsetX: -SPACING, objects };
}

const STAGES = [
  { id: "todo", title: "TO DO", card: "#27466f" },
  { id: "wip", title: "IN WORK", card: "#7a5a12" },
  { id: "done", title: "DONE", card: "#1f5f3b" },
];

export function tasksBoard(state) {
  const objects = frame("TASKS", state.source, GOLD);
  const colW = (BOARD_W - 0.5) / 3;
  STAGES.forEach((stage, c) => {
    const x = -BOARD_W / 2 + 0.25 + colW / 2 + c * colW;
    const all = state.tasks.filter((t) => t.status === stage.id);
    // The newest work on top; a long done column shows its last four.
    const list = [...all].sort((a, b) => b.id - a.id).slice(0, 4);
    objects.push(text(x, BOARD_H - 0.5, 0.09, `${stage.title}  ${all.length}`, 0.15, DIM));
    list.forEach((t, i) => {
      const y = BOARD_H - 0.98 - i * 0.64;
      const lines = wrap(`#${t.id} ${t.title}`, 22, 2);
      objects.push(box(x, y, 0.085, colW - 0.16, 0.54, 0.05, stage.card, { rotation: [0, 0, (i + c) % 2 ? 0.006 : -0.006] }));
      objects.push(text(x, y + 0.14, 0.13, lines[0] ?? "", 0.11));
      if (lines[1]) objects.push(text(x, y + 0.0, 0.13, lines[1], 0.11));
      objects.push(text(x, y - 0.17, 0.13, t.who ? clip(t.who, 22) : "nobody yet", 0.085, t.who ? "#ffe2a6" : "#8f98a6"));
    });
    if (all.length > list.length) objects.push(text(x, 0.5, 0.09, `and ${all.length - list.length} more`, 0.09, DIM));
  });
  if (!state.tasks.length) objects.push(emptyLine("No task yet."));
  return { key: "tasks", name: "Deal room: tasks", offsetX: 0, objects };
}

const OFFER_LOOK = {
  waiting: { card: "#5c1712", chip: "WAITS FOR A PERSON", chipColor: "#ff8a7a" },
  approved: { card: "#1f5f3b", chip: "APPROVED", chipColor: "#8ff0b5" },
  refused: { card: "#2a2d34", chip: "REFUSED", chipColor: "#98a1ae" },
};

// The one offer a person can decide now: the oldest that waits.
export function offerOnTheStones(state) {
  return state.offers.filter((o) => o.status === "waiting").sort((a, b) => a.id - b.id)[0] ?? null;
}

export function offersBoard(state) {
  const objects = frame("OFFERS", "an agent drafts, a person approves", "#ff6b5a");
  const waiting = offerOnTheStones(state);
  const rest = state.offers.filter((o) => o !== waiting).sort((a, b) => b.id - a.id).slice(0, waiting ? 2 : 3);
  const list = waiting ? [waiting, ...rest] : rest;
  if (!list.length) objects.push(emptyLine("No offer yet."));
  list.forEach((o, i) => {
    const y = BOARD_H - 0.8 - i * 0.92;
    const look = OFFER_LOOK[o.status] ?? OFFER_LOOK.refused;
    const body = wrap(o.text.replace(/^Price:.*$/m, ""), 62, 2);
    objects.push(box(0, y, 0.085, BOARD_W - 0.5, 0.82, 0.05, look.card));
    objects.push(text(0, y + 0.26, 0.13, clip(`#${o.id}  ${o.title}`, 46), 0.15));
    objects.push(text(0, y + 0.07, 0.13, clip(`${o.amount ?? "price to be agreed"}${o.who ? `  ·  drafted by ${o.who}` : ""}`, 60), 0.11, "#ffe2a6"));
    if (body[0]) objects.push(text(0, y - 0.09, 0.13, body[0], 0.09, "#e7d9d6"));
    objects.push(text(0, y - 0.28, 0.13, look.chip, 0.11, look.chipColor));
  });

  // The two stones on the floor. They only exist while an offer waits.
  if (waiting) {
    const stone = ([x, , z], color, label, hint) => {
      // A cylinder of scale 1 is one metre across, so the disc is as wide as the circle that counts.
      const d = STONE_RADIUS * 2;
      objects.push({ type: "cylinder", position: [x, 0.03, z], scale: [d + 0.24, 0.06, d + 0.24], color: "#f3ecdc", roughness: 0.6 });
      objects.push({ type: "cylinder", position: [x, 0.07, z], scale: [d, 0.08, d], color, roughness: 0.5, emissive: color, emissiveIntensity: 0.55 });
      objects.push(text(x, 2.35, z, label, 0.2, color));
      objects.push(text(x, 2.12, z, hint, 0.1, INK));
    };
    stone(STONE_APPROVE, "#3ddc84", "APPROVE", `stand here 3 seconds: offer #${waiting.id}`);
    stone(STONE_REFUSE, "#ff5a4d", "REFUSE", "stand here 3 seconds");
  }
  return { key: "offers", name: "Deal room: offers", offsetX: SPACING, objects };
}

export function boards(state) {
  return [messagesBoard(state), tasksBoard(state), offersBoard(state)];
}
