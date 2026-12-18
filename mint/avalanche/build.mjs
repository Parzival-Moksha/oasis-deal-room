#!/usr/bin/env node
// Compiles ProjectCoin.sol into ProjectCoin.json (abi + bytecode). Run once after changing the contract:
//   node avalanche/build.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const solc = createRequire(import.meta.url)("solc");
const source = fs.readFileSync(path.join(here, "ProjectCoin.sol"), "utf8");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "ProjectCoin.sol": { content: source } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
})));
const errors = (out.errors ?? []).filter((e) => e.severity === "error");
if (errors.length) { for (const e of errors) console.error(e.formattedMessage); process.exit(1); }
const c = out.contracts["ProjectCoin.sol"].ProjectCoin;
fs.writeFileSync(path.join(here, "ProjectCoin.json"), JSON.stringify({ compiler: solc.version(), abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }, null, 2) + "\n");
console.log(`compiled with ${solc.version()}: ${c.evm.bytecode.object.length / 2} bytes`);
