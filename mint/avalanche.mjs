#!/usr/bin/env node
// A client project's coin on Avalanche's test network (Fuji C-Chain): one transaction creates a plain
// ERC-20 with a fixed supply, owned by our own wallet. The Avalanche twin of mint.mjs, and it prints
// the same kind of record, so the coin rite can use either.
//
//   node avalanche.mjs wallet                      make the wallet once (prints the address only)
//   node avalanche.mjs coin --name "Ramen Grant" --symbol RAMEN --base-url https://.../meta
//                           [--description "..."] [--image https://...] [--send]
//
// Without --send it is a dry run: it estimates the cost and checks the wallet can pay, and spends nothing.
//
// Fences: the network is pinned to Fuji (chain id 43113) and the script stops if the node says anything
// else. There is no flag for another network, another node or another wallet. The key file is never printed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ContractFactory, JsonRpcProvider, Wallet, formatEther, parseUnits } from "ethers";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEY_FILE = path.join(HERE, ".keys", "fuji-house.json");
const ARTIFACT = path.join(HERE, "avalanche", "ProjectCoin.json");
const FUJI_RPC = "https://api.avax-test.network/ext/bc/C/rpc";
const FUJI_CHAIN_ID = 43113n;
const SUPPLY = 1_000_000_000n; // whole coins, the same count the Solana coin has

const die = (msg) => { console.error(`error: ${msg}`); process.exit(1); };
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
for (const a of rest) {
  if (a.startsWith("--") && !["--name", "--symbol", "--base-url", "--description", "--image", "--send"].includes(a)) die(`unknown flag ${a}`);
}

function loadWallet(provider) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(KEY_FILE, "utf8")); } catch { die("there is no wallet yet. Run: node avalanche.mjs wallet"); }
  return new Wallet(saved.privateKey, provider);
}

if (cmd === "wallet") {
  if (fs.existsSync(KEY_FILE)) {
    console.log(`the wallet exists: ${new Wallet(JSON.parse(fs.readFileSync(KEY_FILE, "utf8")).privateKey).address}`);
  } else {
    const w = Wallet.createRandom();
    fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
    fs.writeFileSync(KEY_FILE, JSON.stringify({ address: w.address, privateKey: w.privateKey, madeAt: new Date().toISOString(), network: "Avalanche Fuji testnet" }, null, 2), { mode: 0o600 });
    console.log(`made a new wallet: ${w.address}`);
  }
  console.log("Fund it with test AVAX from the Fuji faucet (C-Chain). It is for the test network only.");
  process.exit(0);
}
if (cmd !== "coin") die("say what to do: wallet, or coin --name ... --symbol ... --base-url ...");

const name = flag("--name"), symbol = flag("--symbol"), baseUrl = flag("--base-url");
if (!name || name.length > 32) die("--name is needed, at most 32 characters");
if (!symbol || !/^[A-Z0-9]{2,10}$/.test(symbol)) die("--symbol is needed: 2 to 10 capital letters or digits");
if (!baseUrl || !/^https?:\/\//.test(baseUrl)) die("--base-url is needed: where the coin's public record will live");
const send = rest.includes("--send");

const provider = new JsonRpcProvider(FUJI_RPC, undefined, { staticNetwork: true });
const net = await provider.getNetwork().catch((e) => die(`the Fuji node did not answer (${e.shortMessage || e.message})`));
if (net.chainId !== FUJI_CHAIN_ID) die(`the node is not Fuji (chain id ${net.chainId}). Nothing was done.`);

const wallet = loadWallet(provider);
const artifact = JSON.parse(fs.readFileSync(ARTIFACT, "utf8"));
const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
const uri = `${baseUrl.replace(/\/$/, "")}/${symbol.toLowerCase()}.json`;
const args = [name, symbol, uri, parseUnits(SUPPLY.toString(), 18)];

const balance = await provider.getBalance(wallet.address);
console.log(`wallet ${wallet.address} holds ${formatEther(balance)} AVAX`);

const deployTx = await factory.getDeployTransaction(...args);
const fee = await provider.getFeeData();
const price = fee.maxFeePerGas ?? fee.gasPrice;
let gas = null, simFailed = false;
try { gas = await provider.estimateGas({ ...deployTx, from: wallet.address }); } catch (e) { simFailed = true; console.log(`simulation FAILED: ${e.shortMessage || e.message}`); }
const estimate = gas !== null && price ? gas * price : null;
if (estimate !== null && balance < estimate) { simFailed = true; console.log(`simulation FAILED: the wallet cannot pay ${formatEther(estimate)} AVAX`); }

const record = {
  chain: "avalanche",
  cluster: "fuji",
  chainId: Number(net.chainId),
  sent: false,
  name, symbol, uri,
  supply: SUPPLY.toString(),
  creator: wallet.address,
  mint: null,
  signature: null,
  costSol: estimate !== null ? Number(formatEther(estimate)) : null, // the cost in the chain's own money (AVAX here)
  unit: "AVAX",
  at: new Date().toISOString(),
};

if (!send || simFailed) {
  console.log(send ? "not sent: the dry run failed" : "dry run: nothing was sent");
  console.log(JSON.stringify(record, null, 2));
  process.exit(simFailed && send ? 1 : 0);
}

const contract = await factory.deploy(...args, { gasLimit: (gas * 12n) / 10n });
const tx = contract.deploymentTransaction();
console.log(`sent ${tx.hash}, waiting for the block`);
const receipt = await tx.wait(1, 120_000);
if (!receipt || receipt.status !== 1) die("the transaction did not go through");
record.sent = true;
record.mint = await contract.getAddress();
record.signature = tx.hash;
record.costSol = Number(formatEther(receipt.gasUsed * (receipt.gasPrice ?? price)));
record.block = receipt.blockNumber;
record.at = new Date().toISOString();
fs.mkdirSync(path.join(HERE, "out"), { recursive: true });
fs.writeFileSync(path.join(HERE, "out", `fuji-${symbol.toLowerCase()}-${Date.now()}.json`), JSON.stringify(record, null, 2));
console.log(JSON.stringify(record, null, 2));
