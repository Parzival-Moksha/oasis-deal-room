// Three small coin pages. No scripts, no fonts or files from other hosts: one HTML file and coin.jpg.
// The block between COIN_START and COIN_END is the place the coin address is stamped into by `minted`.
import { escapeHtml as e } from "./lib.mjs";

export const COIN_START = "<!--COIN_START-->";
export const COIN_END = "<!--COIN_END-->";

export function coinBlock(coin) {
  if (!coin) {
    return `${COIN_START}<div class="coin waiting"><span class="label">Coin address</span>` +
      `<span class="addr">not minted yet</span></div>${COIN_END}`;
  }
  return `${COIN_START}<div class="coin live"><span class="label">Coin address (${e(coin.chain || "Solana devnet")}, test money)</span>` +
    `<code class="addr">${e(coin.mint)}</code>` +
    `<a class="scan" href="${e(coin.solscan)}" rel="noopener">See it on ${e(coin.explorer || "Solscan")}</a></div>${COIN_END}`;
}

// Put the coin block into a page that was rendered earlier.
export function stamp(html, coin) {
  const a = html.indexOf(COIN_START);
  const b = html.indexOf(COIN_END);
  if (a < 0 || b < a) throw new Error("the page has no place for the coin address");
  return html.slice(0, a) + coinBlock(coin) + html.slice(b + COIN_END.length);
}

const base = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;line-height:1.55}
img{display:block;max-width:100%;height:auto}
.wrap{max-width:680px;margin:0 auto;padding:24px 20px 56px}
.coin{display:flex;flex-direction:column;gap:8px;margin-top:28px;padding:16px;border-radius:12px}
.coin .label{font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.7}
.coin .addr{font-family:ui-monospace,Consolas,monospace;font-size:14px;word-break:break-all}
.coin .scan{align-self:flex-start;margin-top:4px;padding:10px 16px;border-radius:999px;text-decoration:none;font-weight:600}
.story{white-space:pre-line}
footer{margin-top:36px;font-size:12px;opacity:.6}
`;

const styles = {
  // dark, a standing stone
  stone: `
body{background:#0c0b0a;color:#ece7df;font-family:Georgia,'Times New Roman',serif}
.pic{width:min(72vw,320px);aspect-ratio:1;object-fit:cover;border-radius:50%;margin:24px auto 20px;border:3px solid #8a1c1c;box-shadow:0 0 60px #8a1c1c55}
header{text-align:center}
h1{font-size:clamp(30px,8vw,46px);margin:0;letter-spacing:.02em}
.ticker{display:inline-block;margin-top:10px;padding:4px 14px;border:1px solid #8a1c1c;border-radius:999px;color:#e06a5a;font-family:ui-monospace,Consolas,monospace}
.pitch{font-size:19px;font-style:italic;text-align:center;margin:22px 0;color:#cfc6b8}
.story{font-size:17px;color:#d9d2c6}
.coin{background:#161412;border:1px solid #2a2622}
.coin.live{border-color:#8a1c1c}
.coin .scan{background:#8a1c1c;color:#fff}
`,
  // light, a printed page
  paper: `
body{background:#f6f1e7;color:#1d1a16;font-family:Georgia,'Times New Roman',serif}
header{border-bottom:2px solid #1d1a16;padding-bottom:16px}
h1{font-size:clamp(32px,9vw,54px);line-height:1.05;margin:8px 0 0}
.ticker{font-family:ui-monospace,Consolas,monospace;font-size:14px;letter-spacing:.12em}
.pic{width:100%;aspect-ratio:16/10;object-fit:cover;margin:20px 0;border:1px solid #1d1a16}
.pitch{font-size:21px;font-weight:700;margin:0 0 14px}
.story{font-size:17px}
.coin{background:#fffdf8;border:1px solid #1d1a16;border-radius:0}
.coin .scan{background:#1d1a16;color:#f6f1e7;border-radius:0}
`,
  // loud, a poster
  neon: `
body{background:#07061a;color:#f4f2ff;font-family:system-ui,'Segoe UI',Arial,sans-serif;background-image:radial-gradient(circle at 20% 0,#3b1a8a55,transparent 55%),radial-gradient(circle at 90% 30%,#00d1b255,transparent 50%)}
header{display:flex;flex-direction:column;gap:6px}
.pic{width:100%;aspect-ratio:1;object-fit:cover;border-radius:24px;margin:8px 0 20px;box-shadow:0 20px 60px #6a3df055}
h1{font-size:clamp(34px,10vw,60px);line-height:1;margin:0;font-weight:800;background:linear-gradient(90deg,#00e5c3,#b28cff);-webkit-background-clip:text;background-clip:text;color:transparent}
.ticker{align-self:flex-start;padding:6px 14px;border-radius:999px;background:#00e5c3;color:#07061a;font-weight:800;font-family:ui-monospace,Consolas,monospace}
.pitch{font-size:20px;font-weight:600;margin:18px 0 10px}
.story{font-size:16px;color:#d6d1f5}
.coin{background:#12103a;border:1px solid #2c2970}
.coin.live{border-color:#00e5c3}
.coin .scan{background:#00e5c3;color:#07061a}
`,
};

export function renderPage({ template, name, ticker, pitch, story, coin = null }) {
  const css = styles[template];
  if (!css) throw new Error("unknown template");
  const head = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(name)} ($${e(ticker)})</title>
<meta name="description" content="${e(pitch)}">
<style>${base}${css}</style>
</head>
<body class="t-${e(template)}">
<div class="wrap">`;
  const pic = `<img class="pic" src="coin.jpg" alt="${e(name)}">`;
  const tick = `<span class="ticker">$${e(ticker)}</span>`;
  const top = template === "stone"
    ? `<header>${pic}<h1>${e(name)}</h1>${tick}</header>`
    : template === "paper"
      ? `<header>${tick}<h1>${e(name)}</h1></header>${pic}`
      : `<header>${pic}${tick}<h1>${e(name)}</h1></header>`;
  return `${head}
${top}
<p class="pitch">${e(pitch)}</p>
<p class="story">${e(story)}</p>
${coinBlock(coin)}
<footer>Made on a test network. This coin is test money and is worth nothing.</footer>
</div>
</body>
</html>
`;
}
