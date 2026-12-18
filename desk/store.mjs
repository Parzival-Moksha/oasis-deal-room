// Picks where the project lives: a GitHub repository (DESK_REPO=owner/name) or one file on this machine.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { githubStore } from "./store-github.mjs";
import { localStore } from "./store-local.mjs";

export const DESK_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(DESK_DIR, "data");

export function openStore() {
  const repo = (process.env.DESK_REPO || "").trim();
  return repo ? githubStore(repo) : localStore(path.join(DATA_DIR, "local.json"));
}
