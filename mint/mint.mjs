#!/usr/bin/env node
// Alpha: launch a coin on Meteora's Dynamic Bonding Curve (DBC), signed by us.
// No API key, no account on anyone's website. A keypair file and an RPC are enough.
//
//   node mint.mjs wallet                      make or show the wallet (prints the public key only)
//   node mint.mjs config                      once: create our curve ("config"), saved to config.<cluster>.json
//   node mint.mjs coin --name .. --symbol ..  per coin: metadata, mint, pool, optional first buy
//
// Nothing is sent unless --send is given: the default is a simulation that reports the cost.
// The default cluster is devnet. Mainnet needs --cluster mainnet, and --send there also needs --yes-mainnet.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
  DynamicBondingCurveClient,
  MigrationFeeOption,
  MigrationOption,
  TokenAuthorityOption,
  TokenDecimal,
  TokenType,
  buildCurveWithMarketCap,
  deriveDbcPoolAddress,
} from "@meteora-ag/dynamic-bonding-curve-sdk";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------- the curve every coin of ours launches on (decided once, in `config`) ----------
// Market caps are in SOL. These are pump-like starting numbers, not a decision yet.
const CURVE = {
  totalTokenSupply: 1_000_000_000,
  initialMarketCapSol: 30,
  migrationMarketCapSol: 400,
  tradingFeeBps: 100, // 1 % on the curve
  creatorTradingFeePercentage: 100, // the coin's creator takes our whole share: "their wallet, their fees"
};

function curveConfig() {
  return buildCurveWithMarketCap({
    token: {
      tokenType: TokenType.SPLToken,
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: TokenDecimal.NINE,
      tokenAuthorityOption: TokenAuthorityOption.Immutable, // nobody can edit the coin afterwards
      totalTokenSupply: CURVE.totalTokenSupply,
      leftover: 0,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
        feeSchedulerParam: {
          startingFeeBps: CURVE.tradingFeeBps,
          endingFeeBps: CURVE.tradingFeeBps,
          numberOfPeriod: 0,
          totalDuration: 0,
        },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: CollectFeeMode.QuoteToken,
      creatorTradingFeePercentage: CURVE.creatorTradingFeePercentage,
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.FixedBps100,
      migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
    },
    liquidityDistribution: {
      // after graduation the liquidity is locked for good, and the creator collects its fees
      partnerPermanentLockedLiquidityPercentage: 0,
      partnerLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: 100,
      creatorLiquidityPercentage: 0,
    },
    lockedVesting: {
      totalLockedVestingAmount: 0,
      numberOfVestingPeriod: 0,
      cliffUnlockAmount: 0,
      totalVestingDuration: 0,
      cliffDurationFromMigrationTime: 0,
    },
    activationType: ActivationType.Timestamp,
    initialMarketCap: CURVE.initialMarketCapSol,
    migrationMarketCap: CURVE.migrationMarketCapSol,
  });
}

// ---------- arguments ----------
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
const cluster = args.cluster === "mainnet" ? "mainnet" : "devnet";
const RPC =
  (typeof args.rpc === "string" && args.rpc) ||
  process.env.SOLANA_RPC_URL ||
  (cluster === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");
const keypairPath = path.resolve(
  HERE,
  typeof args.keypair === "string" ? args.keypair : `.keys/${cluster}-house.json`,
);
const configFile = path.join(HERE, `config.${cluster}.json`);
const SEND = args.send === true;
// --as <address>: dry run as somebody else's funded address (no key needed, never sent).
// Lets us read the real cost before our own wallet holds anything.
const AS = typeof args.as === "string" ? new PublicKey(args.as) : null;
if (AS && SEND) { console.error("error: --as is a dry run only, it cannot be combined with --send"); process.exit(1); }

function die(msg) { console.error("error: " + msg); process.exit(1); }
const sol = (lamports) => Number(lamports) / LAMPORTS_PER_SOL;

function loadKeypair(file, { create = false } = {}) {
  if (!fs.existsSync(file)) {
    if (!create) die(`no wallet at ${file}. Run: node mint.mjs wallet --cluster ${cluster}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const kp = Keypair.generate();
    fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    return kp;
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

// Simulate with the real signatures, and say what the payer would pay.
async function simulate(connection, tx, signers, payerKey) {
  const before = await connection.getBalance(payerKey);
  if (!AS) tx.sign(...signers);
  const res = await connection.simulateTransaction(tx, undefined, [payerKey]);
  const v = res.value;
  const after = v.accounts?.[0]?.lamports;
  return {
    ok: v.err === null,
    err: v.err,
    units: v.unitsConsumed,
    costSol: after === undefined || after === null ? null : sol(before - after),
    balanceSol: sol(before),
    logs: v.logs ?? [],
  };
}

async function finish(connection, tx, signers, payerKey, label) {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = payerKey;
  const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
  const sim = await simulate(connection, tx, signers, payerKey);
  console.log(`${label}: ${size} bytes, simulation ${sim.ok ? "ok" : "FAILED"}, ` +
    `${sim.units ?? "?"} compute units, costs ${sim.costSol ?? "?"} SOL (wallet holds ${sim.balanceSol} SOL)`);
  if (!sim.ok) {
    console.log(JSON.stringify(sim.err));
    console.log(sim.logs.slice(-12).join("\n"));
    return { sim, signature: null };
  }
  if (!SEND) return { sim, signature: null };
  if (cluster === "mainnet" && args["yes-mainnet"] !== true) {
    die("this would spend real SOL. Add --yes-mainnet to send on mainnet.");
  }
  const signature = await sendAndConfirmTransaction(connection, tx, signers, { commitment: "confirmed" });
  console.log(`${label}: sent, ${signature}`);
  return { sim, signature };
}

function withPriority(tx) {
  const micro = Number(args.priority ?? 0);
  if (micro > 0) tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: micro }));
  return tx;
}

// ---------- commands ----------
async function cmdWallet() {
  const existed = fs.existsSync(keypairPath);
  const kp = loadKeypair(keypairPath, { create: true });
  const connection = new Connection(RPC, "confirmed");
  if (args.airdrop && cluster === "devnet") {
    const amount = Number(args.airdrop === true ? 1 : args.airdrop);
    const sig = await connection.requestAirdrop(kp.publicKey, Math.round(amount * LAMPORTS_PER_SOL));
    const bh = await connection.getLatestBlockhash();
    await connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
  }
  const balance = await connection.getBalance(kp.publicKey);
  console.log(JSON.stringify({
    cluster, wallet: kp.publicKey.toBase58(), balanceSol: sol(balance),
    file: keypairPath, created: !existed,
  }, null, 2));
}

async function cmdConfig() {
  const payer = AS ? null : loadKeypair(keypairPath);
  const payerKey = AS ?? payer.publicKey;
  const connection = new Connection(RPC, "confirmed");
  const client = new DynamicBondingCurveClient(connection, "confirmed");
  const config = Keypair.generate();
  const tx = withPriority(await client.partner.createConfig2({
    config: config.publicKey,
    feeClaimer: payerKey,
    leftoverReceiver: payerKey,
    payer: payerKey,
    quoteMint: NATIVE_MINT,
    ...curveConfig(),
  }));
  const { sim, signature } = await finish(connection, tx, [payer, config], payerKey, "config");
  if (signature) {
    fs.writeFileSync(configFile, JSON.stringify({
      cluster, config: config.publicKey.toBase58(), feeClaimer: payerKey.toBase58(),
      curve: CURVE, signature, costSol: sim.costSol, at: new Date().toISOString(),
    }, null, 2));
    console.log(`saved ${configFile}`);
  } else if (sim.ok) {
    console.log("dry run only. Add --send to create it.");
  }
}

// The file the coin's `uri` points to. Wallets and explorers read name, symbol, description, image.
// The social links are read by trading sites. `banner` is ours: no chain standard has one.
function buildMetadata(mint) {
  const m = {
    name: String(args.name),
    symbol: String(args.symbol),
    description: typeof args.description === "string" ? args.description : "",
    image: typeof args.image === "string" ? args.image : "",
  };
  const links = {};
  for (const k of ["website", "twitter", "telegram"]) {
    if (typeof args[k] === "string") { m[k] = args[k]; links[k] = args[k]; }
  }
  if (m.website) m.external_url = m.website;
  if (Object.keys(links).length) m.extensions = links;
  if (typeof args.banner === "string") m.banner = args.banner;
  m.createdOn = "the Oasis";
  const dir = path.join(HERE, "out", mint);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "metadata.json"), JSON.stringify(m, null, 2));
  return dir;
}

async function cmdCoin() {
  for (const k of ["name", "symbol"]) if (typeof args[k] !== "string") die(`--${k} is required`);
  const name = args.name, symbol = args.symbol;
  if (Buffer.byteLength(name) > 32) die("name is longer than 32 bytes");
  if (Buffer.byteLength(symbol) > 10) die("symbol is longer than 10 bytes");

  const configAddr = typeof args.config === "string"
    ? args.config
    : fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")).config : null;
  if (!configAddr) die(`no config yet. Run: node mint.mjs config --cluster ${cluster} --send`);
  const config = new PublicKey(configAddr);

  const creator = AS ? null : loadKeypair(keypairPath);
  const creatorKey = AS ?? creator.publicKey;
  // We make the coin's address ourselves, so it is known before anything is sent:
  // the page and the metadata can already live at that address.
  const baseMint = Keypair.generate();
  const mint = baseMint.publicKey.toBase58();

  const dir = buildMetadata(mint);
  const uri = typeof args.uri === "string"
    ? args.uri
    : typeof args["base-url"] === "string"
      ? `${args["base-url"].replace(/\/$/, "")}/${mint}/metadata.json`
      : die("give --uri <metadata url>, or --base-url <host> (the file is then <host>/<mint>/metadata.json)");
  if (Buffer.byteLength(uri) > 200) die("uri is longer than 200 bytes");

  const connection = new Connection(RPC, "confirmed");
  const client = new DynamicBondingCurveClient(connection, "confirmed");
  const buySol = Number(args.buy ?? 0);
  const createPoolParam = {
    name, symbol, uri,
    payer: creatorKey,
    poolCreator: creatorKey,
    config,
    baseMint: baseMint.publicKey,
  };
  const tx = withPriority(buySol > 0
    ? await client.creator.createPoolWithFirstBuy({
        createPoolParam,
        firstBuyParam: {
          buyer: creatorKey,
          buyAmount: new BN(Math.round(buySol * LAMPORTS_PER_SOL)),
          minimumAmountOut: new BN(1),
          referralTokenAccount: null,
        },
      })
    : await client.creator.createPool(createPoolParam));

  const pool = deriveDbcPoolAddress(NATIVE_MINT, baseMint.publicKey, config).toBase58();
  const { sim, signature } = await finish(connection, tx, [creator, baseMint], creatorKey, "coin");
  const q = cluster === "devnet" ? "?cluster=devnet" : "";
  const record = {
    cluster, sent: Boolean(signature), mint, pool, config: configAddr,
    creator: creatorKey.toBase58(), name, symbol, uri,
    firstBuySol: buySol, costSol: sim.costSol, signature,
    links: {
      coin: `https://solscan.io/token/${mint}${q}`,
      tx: signature ? `https://solscan.io/tx/${signature}${q}` : null,
      trade: cluster === "mainnet" ? `https://jup.ag/tokens/${mint}` : null,
    },
    at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, "coin.json"), JSON.stringify(record, null, 2));
  console.log(JSON.stringify(record, null, 2));
  if (!signature && sim.ok) console.log("dry run only. Add --send to mint it.");
}

const commands = { wallet: cmdWallet, config: cmdConfig, coin: cmdCoin };
if (!commands[cmd]) {
  console.log([
    "usage:",
    "  node mint.mjs wallet [--cluster devnet|mainnet] [--airdrop 1]",
    "  node mint.mjs config [--cluster ..] [--send]",
    "  node mint.mjs coin --name <name> --symbol <ticker> (--uri <url> | --base-url <host>)",
    "        [--description <text>] [--image <url>] [--banner <url>]",
    "        [--website <url>] [--twitter <url>] [--telegram <url>]",
    "        [--buy <SOL>] [--cluster ..] [--send] [--yes-mainnet]",
    "common: [--keypair <file>] [--rpc <url>] [--priority <microLamports>] [--as <funded address>, dry run only]",
  ].join("\n"));
  process.exit(cmd ? 1 : 0);
}
commands[cmd]().catch((e) => { console.error("error: " + (e?.message ?? e)); if (e?.logs) console.error(e.logs.slice(-12).join("\n")); process.exit(1); });
