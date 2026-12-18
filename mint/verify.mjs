// Read a coin back from the chain: node verify.mjs <mint> [devnet|mainnet]
// Uses the pool address saved in out/<mint>/coin.json: looking a pool up by mint scans the whole
// program, and the public RPC refuses that (429).
import fs from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { DynamicBondingCurveClient } from "@meteora-ag/dynamic-bonding-curve-sdk";
const mint = new PublicKey(process.argv[2]);
const url = process.argv[3] === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com";
const c = new Connection(url, "confirmed");
const client = new DynamicBondingCurveClient(c, "confirmed");
const rec = JSON.parse(fs.readFileSync(new URL("./out/" + mint.toBase58() + "/coin.json", import.meta.url), "utf8"));
const account = await client.state.getPool(new PublicKey(rec.pool));
if (!account) { console.log("no pool at " + rec.pool); process.exit(1); }
const p = { publicKey: new PublicKey(rec.pool), account: account.poolState ?? account };
const supply = await c.getTokenSupply(mint);
console.log(JSON.stringify({
  pool: p.publicKey.toBase58(),
  creator: p.account.creator.toBase58(),
  supply: supply.value.uiAmountString,
  solInCurve: Number(p.account.quoteReserve) / 1e9,
  tokensLeftInCurve: Number(p.account.baseReserve) / 1e6,
  migrated: Boolean(p.account.isMigrated),
}, null, 2));
