// Turns the state of the project into three boards for the room: client messages, tasks, offers.
// Pure: state in, plain shapes and text out. Each board is one crafted scene; text faces +z.
// The room is laid out along x, all boards at z = 0 of the desk's origin, the people standing at +z.

export const BOARD_W = 6.2;
export const BOARD_H = 3.5;
// Boards are designed at full size and drawn at SCALE, so four of them fit a wall 21 m wide.
export const SCALE = 0.8;
export const SPACING = 5.3; // metres between board centres, in the room
export const OFFSET = { messages: -1.5 * SPACING, tasks: -0.5 * SPACING, offers: 0.5 * SPACING, coin: 1.5 * SPACING };
// Where a stone drawn at [x, , z] on a board really lies, relative to the desk's origin.
// Where each board stands in the world: its foot point and how far it is turned about the vertical
// axis, in degrees (0 faces +z). By default the four stand side by side on one wall; a layout file
// can put each one in its own corner of a bigger room.
export function wallLayout(origin) {
  const spot = (key) => ({ at: [origin[0] + OFFSET[key], origin[1], origin[2]], turn: 0 });
  return { messages: spot("messages"), tasks: spot("tasks"), offers: spot("offers"), coin: spot("coin") };
}
const spin = (x, z, deg) => {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [x * c + z * s, -x * s + z * c];
};
// A point given relative to a board (in the board's own metres) as [x, z] in the world.
export function inWorld(spot, p) {
  const [x, z] = spin(p[0] * SCALE, p[2] * SCALE, spot.turn);
  return [spot.at[0] + x, spot.at[2] + z];
}
// Where a person stands to approve or refuse the offer that waits, relative to the offers board.
export const STONE_APPROVE = [-1.3, 0, 3.2];
export const STONE_REFUSE = [1.3, 0, 3.2];
export const STONE_RADIUS = 0.9;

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
// Flat letters with few curve points: bevelled text costs about a million triangles more per room,
// which a guest's laptop feels.
const text = (x, y, z, str, size, color = INK) => ({ type: "text", position: [x, y, z], scale: [1, 1, 1], color, text: String(str), fontSize: size, textDepth: 0.08, textBevel: false, textCurveSegments: 2 });

function frame(title, subtitle, accent, w = BOARD_W) {
  const top = BOARD_H + 0.35;
  return [
    box(0, 0.35 + BOARD_H / 2, 0, w, BOARD_H, 0.14, PANEL),
    box(0, top + 0.1, 0, w + 0.2, 0.16, 0.2, accent, { roughness: 0.4, metalness: 0.3 }),
    box(-w / 2 + 0.2, 0.175, 0, 0.22, 0.35, 0.22, "#2a2d34"),
    box(w / 2 - 0.2, 0.175, 0, 0.22, 0.35, 0.22, "#2a2d34"),
    text(0, top - 0.32, 0.09, title, 0.36, accent),
    text(0, top - 0.66, 0.09, clip(subtitle, 90), 0.12, DIM),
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
  return { key: "messages", name: "Deal room: client messages", objects };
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
  return { key: "tasks", name: "Deal room: tasks", objects };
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
      objects.push(text(x, 0.66, z, label, 0.2, color));
      objects.push(text(x, 0.44, z, hint, 0.1, INK));
    };
    stone(STONE_APPROVE, "#3ddc84", "APPROVE", `stand here 3 seconds: offer #${waiting.id}`);
    stone(STONE_REFUSE, "#ff5a4d", "REFUSE", "stand here 3 seconds");
  }
  return { key: "offers", name: "Deal room: offers", objects };
}

// ---------- the coin ----------
// Where a person stands to approve or refuse the spend, relative to the coin board.
export const RITE_APPROVE = [-0.6, 0, 3.2];
export const RITE_REFUSE = [2.0, 0, 3.2];
const RITE_STONES = ["picture", "lore", "page", "sign", "minted"];
const sol = (n) => { const v = Number(n); return v > 0 && v < 0.0001 ? "under 0.0001" : (Math.round(v * 1e4) / 1e4).toString(); };
const clock = (iso) => new Date(iso).toTimeString().slice(0, 8);

export function coinBoard(rite) {
  const objects = frame("THE COIN", `one sentence in, one coin out - ${rite?.chain ?? "a test network"}, test money`, "#35d0ba");
  if (!rite) {
    objects.push(emptyLine("No coin yet. It starts when an offer is approved."));
    return { key: "coin", name: "Deal room: the coin", objects };
  }
  const waiting = Boolean(rite.waiting);
  wrap(`"${rite.idea}"`, 64, 2).forEach((l, i) => objects.push(text(0, BOARD_H - 0.56 - i * 0.14, 0.09, l, 0.09, "#cfc7ba")));

  // the five stones of the rite, as lamps on the board
  RITE_STONES.forEach((name, i) => {
    const x = -2.2 + i * 1.1, y = BOARD_H - 1.05;
    const lit = rite.stones[name];
    const red = name === "sign" && (waiting || rite.minting);
    const color = lit ? "#e6bd5a" : red ? "#ff3b2f" : "#2b2723";
    const lamp = { type: "sphere", position: [x, y, 0.14], scale: [0.34, 0.34, 0.16], color, roughness: 0.4 };
    if (lit || red) { lamp.emissive = color; lamp.emissiveIntensity = lit ? 0.9 : 1.2; }
    if (red) lamp.animation = { type: "pulse", speed: 2, amplitude: 0.12 };
    objects.push(lamp);
    objects.push(text(x, y - 0.3, 0.09, name.toUpperCase(), 0.09, lit ? "#f0e3c0" : red ? "#ff8a7a" : "#8d857a"));
  });

  if (rite.name) {
    objects.push(text(0, BOARD_H - 1.7, 0.09, clip(rite.name, 28), 0.26));
    objects.push(text(0, BOARD_H - 1.95, 0.09, "$" + rite.ticker, 0.14, "#e6bd5a"));
    wrap(rite.pitch, 66, 2).forEach((l, i) => objects.push(text(0, BOARD_H - 2.14 - i * 0.13, 0.09, l, 0.09, "#bdb5a8")));
  } else {
    objects.push(text(0, BOARD_H - 1.85, 0.09, "the agent is choosing a name…", 0.14, DIM));
  }

  const y = 0.76;
  const banner = (color, big, small) => {
    objects.push(box(0, y, 0.085, BOARD_W - 0.5, 0.62, 0.05, color));
    objects.push(text(0, y + 0.1, 0.13, big, 0.15));
    if (small) objects.push(text(0, y - 0.14, 0.13, small, 0.09, "#f3ecdc"));
  };
  if (rite.coin) {
    banner("#1f5f3b", rite.stones.minted ? "MINTED" : "MINTED · stamping the page", `${rite.coin}  -  cost ${sol(rite.costSol)} ${rite.unit} of test money`);
  } else if (waiting) {
    banner("#7d130d", `THIS SPENDS ${sol(rite.waiting.costSol)} ${rite.unit} OF TEST MONEY`,
      `${sol(rite.waiting.createSol)} to create the coin, ${sol(rite.waiting.firstBuySol)} to buy  -  a person decides on the red stone before ${clock(rite.waiting.expiresAt)}`);
  } else if (rite.minting) {
    banner("#7a5a12", "APPROVED · MINTING NOW", "a person approved the spend; the coin is being created on chain");
  } else if (rite.status === "refused") {
    banner("#2a2d34", "REFUSED", "a person refused the spend. Nothing was minted, nothing was spent.");
  } else if (rite.status === "expired") {
    banner("#2a2d34", "NOBODY CAME TO THE RED STONE IN TIME", "Nothing was minted, nothing was spent. Stand on the amber stone to ask again.");
  } else if (!rite.live) {
    banner("#2a2d34", "THE RITE STOPPED", "Nothing was minted, nothing was spent.");
  } else {
    banner("#1b2530", "THE AGENT IS WORKING", "name and ticker, then the picture, then the launch page");
  }

  if (rite.retry) {
    const [x, , z] = RITE_APPROVE, d = STONE_RADIUS * 2, color = "#f0a63a";
    objects.push({ type: "cylinder", position: [x, 0.03, z], scale: [d + 0.24, 0.06, d + 0.24], color: "#f3ecdc", roughness: 0.6 });
    objects.push({ type: "cylinder", position: [x, 0.07, z], scale: [d, 0.08, d], color, roughness: 0.5, emissive: color, emissiveIntensity: 0.6 });
    objects.push(text(x, 0.66, z, "ASK AGAIN", 0.2, color));
    objects.push(text(x, 0.44, z, "stand here 3 seconds: the agent asks for the spend once more", 0.1, INK));
  }
  if (waiting) {
    const stone = ([x, , z], d, color, label, hint, size) => {
      objects.push({ type: "cylinder", position: [x, 0.03, z], scale: [d + 0.24, 0.06, d + 0.24], color: "#f3ecdc", roughness: 0.6 });
      objects.push({ type: "cylinder", position: [x, 0.07, z], scale: [d, 0.08, d], color, roughness: 0.5, emissive: color, emissiveIntensity: 0.7 });
      objects.push(text(x, 0.66, z, label, size, color));
      objects.push(text(x, 0.44, z, hint, 0.1, INK));
    };
    stone(RITE_APPROVE, STONE_RADIUS * 2, "#ff3b2f", "THE RED STONE", `stand here 3 seconds to spend ${sol(rite.waiting.costSol)} ${rite.unit}`, 0.22);
    stone(RITE_REFUSE, STONE_RADIUS * 1.2, "#8f98a6", "REFUSE", "stand here 3 seconds", 0.14);
  }
  return { key: "coin", name: "Deal room: the coin", objects };
}

// ---------- who worked ----------
// The company's day: every person with their own hours and their agents' hours, and every agent
// with the person it works for. The numbers come from the Oasis (names and numbers only).
const COMPANY_W = 11.6;
const hours = (min) => {
  const m = Math.max(0, Math.round(Number(min) || 0));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
};
const tokens = (n) => {
  if (!Number.isFinite(Number(n)) || n === null) return "-";
  const v = Number(n);
  return v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : v >= 1e3 ? `${Math.round(v / 1e3)} k` : String(v);
};

export function companyBoard(company) {
  const objects = frame("WHO WORKED TODAY", "every person, and every agent with the person it works for", "#7fd1ff", COMPANY_W);
  const people = [...(company?.leaderboard ?? [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)).slice(0, 6);
  const agents = [...(company?.agents ?? [])].sort((a, b) => (b.netSec ?? 0) - (a.netSec ?? 0)).slice(0, 7);
  if (!people.length && !agents.length) {
    objects.push(emptyLine("No numbers yet."));
    return { key: "company", name: "Deal room: who worked", objects };
  }
  const table = (cx, title, heads, rows, step, size) => {
    objects.push(text(cx, BOARD_H - 0.62, 0.09, title, 0.17, "#7fd1ff"));
    heads.forEach(([dx, label]) => { if (label) objects.push(text(cx + dx, BOARD_H - 0.9, 0.09, label, 0.085, DIM)); });
    rows.forEach((cells, i) => {
      const y = BOARD_H - 1.26 - i * step;
      objects.push(box(cx, y, 0.085, 5.5, step - 0.06, 0.05, i % 2 ? "#1b1f27" : "#232936"));
      cells.forEach((cell, c) => objects.push(text(cx + heads[c][0], y, 0.13, clip(String(cell ?? ""), 15), size, c === 1 ? INK : c === heads.length - 1 ? GOLD : "#cfd6e2")));
    });
  };
  table(-2.9, "PEOPLE",
    [[-2.4, "RANK"], [-1.35, "WHO"], [0.15, "OWN TIME"], [1.3, "THEIR AGENTS"], [2.35, "SCORE"]],
    people.map((p) => [p.rank ?? "", p.user, hours(p.carbonMin), hours(p.siliconNetMin), Math.round(Number(p.score) || 0)]), 0.46, 0.18);
  table(2.9, "AGENTS",
    [[-2.55, ""], [-1.6, "AGENT"], [-0.2, "WORKS FOR"], [0.8, "WORKING"], [1.6, "AWAKE"], [2.4, "TOKENS"]],
    agents.map((a, i) => [i + 1, a.name, a.owner, hours((a.netSec ?? 0) / 60), hours((a.grossSec ?? 0) / 60), tokens(a.tokens)]), 0.33, 0.13);
  return { key: "company", name: "Deal room: who worked", objects };
}

// ---------- a new take ----------
// One stone on the floor for rehearsing: three seconds on it put every card away and stop a running
// coin rite, and a little later the client writes again. Drawn only where the layout gives it a spot.
export function takeStone(take) {
  const resting = Boolean(take?.clientIn || take?.resting);
  const d = STONE_RADIUS * 2, color = resting ? "#59606b" : "#6f8fb8";
  const hint = take?.clientIn ? `boards cleared - the client writes at ${take.clientIn}`
    : resting ? "a take just began - this stone sleeps for two minutes"
    : "stand here 3 seconds: boards cleared, the client writes again";
  return { key: "take", name: "Deal room: new take", objects: [
    { type: "cylinder", position: [0, 0.03, 0], scale: [d + 0.24, 0.06, d + 0.24], color: "#f3ecdc", roughness: 0.6 },
    { type: "cylinder", position: [0, 0.07, 0], scale: [d, 0.08, d], color, roughness: 0.5, emissive: color, emissiveIntensity: 0.35 },
    text(0, 0.66, 0, "NEW TAKE", 0.2, color),
    text(0, 0.44, 0, hint, 0.1, INK),
  ] };
}

function shrink(o) {
  const out = { ...o, position: o.position.map((n) => n * SCALE) };
  if (o.type === "text") out.fontSize = o.fontSize * SCALE;
  else out.scale = o.scale.map((n) => n * SCALE);
  return out;
}

function turned(o, deg) {
  if (!deg) return o;
  const [x, z] = spin(o.position[0], o.position[2], deg);
  const r = o.rotation ?? [0, 0, 0];
  return { ...o, position: [x, o.position[1], z], rotation: [r[0], r[1] + (deg * Math.PI) / 180, r[2]] };
}

// The fifth board, who worked, is drawn only where the layout gives it a spot.
export function boards(state, rite = null, layout, company = null, take = null) {
  return [messagesBoard(state), tasksBoard(state), offersBoard(state), coinBoard(rite), companyBoard(company), takeStone(take)]
    .filter((b) => layout[b.key])
    .map((b) => {
      const spot = layout[b.key];
      return { ...b, position: spot.at, objects: b.objects.map((o) => turned(shrink(o), spot.turn)) };
    });
}
