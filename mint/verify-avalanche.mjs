#!/usr/bin/env node
// Reads a coin back from Avalanche's test network, to prove it exists:  node verify-avalanche.mjs <address>
import { Contract, JsonRpcProvider, formatUnits } from "ethers";
const address = process.argv[2];
if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? "")) { console.error("error: give the coin's address"); process.exit(1); }
const provider = new JsonRpcProvider("https://api.avax-test.network/ext/bc/C/rpc", undefined, { staticNetwork: true });
const coin = new Contract(address, [
  "function name() view returns (string)", "function symbol() view returns (string)", "function uri() view returns (string)",
  "function totalSupply() view returns (uint256)",
], provider);
const code = await provider.getCode(address);
if (code === "0x") { console.error("error: there is no contract at that address on Fuji"); process.exit(1); }
console.log(JSON.stringify({
  chainId: Number((await provider.getNetwork()).chainId), address,
  name: await coin.name(), symbol: await coin.symbol(), uri: await coin.uri(),
  totalSupply: formatUnits(await coin.totalSupply(), 18),
  explorer: `https://testnet.snowtrace.io/address/${address}`,
}, null, 2));
