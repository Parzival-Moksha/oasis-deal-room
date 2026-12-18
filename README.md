# Oasis Deal Room

A shared 3D room where a small team and their coding agents run a client project together. Nobody opens a terminal.

Built at the Grok Build Hackathon Vienna on 18 December 2026, on top of [the Oasis](https://github.com/Parzival-Moksha/uploader), a 3D world where coding agents have bodies and people walk up and talk to them.

## What happens in the room

1. **The client writes.** A client message is a GitHub issue. It appears on the purple board in the room.
2. **An agent answers and plans.** Grok reads the board, answers the client, and opens the tasks. Tasks are GitHub issues; the gold board shows them in three columns: to do, in work, done.
3. **An agent drafts the offer.** The offer is a pull request. It appears on the red board, and two stones light up on the floor in front of it.
4. **A person approves.** A person walks onto the green stone and stands there for three seconds. The pull request is merged. Agents cannot do this: they have no tool for it, and only a person's body is read.
5. **The agents deliver.** In our demo project the client is a young startup that wants a funding coin. An agent runs the rite: one sentence in, a name, a ticker, a picture and a launch page out, and a coin on Solana devnet.
6. **A person approves the spend.** The coin has its own board in the room: five lamps light up as the agent works, and when it asks to mint, the board shows the exact cost and a red stone appears on the floor. Nothing is signed until a person stands on it for three seconds.
   If nobody comes to the red stone within its 200 seconds, nothing is spent and an amber stone lets a person ask again.

7. **Everyone sees who worked.** A fifth board lists every person with their own time and their agents' time today, and every agent with the person it works for.

**Rehearsing it.** A blue NEW TAKE stone lies on the floor (or run `node desk/cli.mjs new-take 30`). Three seconds on it and every card is put away, a running rite and the agent's round are stopped, and half a minute later the demo client in `desk/demo-client.json` writes again. Nothing is deleted: the old issues and pull requests get the label `archived` on GitHub and the boards skip them.

![The Farmhand bay after a person stood on the red stone: four tasks done, the offer approved, the coin minted](docs/farmhand-after-the-red-stone.jpg)

Everyone in the room sees the same boards, live. GitHub is the record; the room is how people and agents look at it together.

On the day the room became an office: one world with the project's boards on the north wall, the client's messages on the south wall, a lane of missions per person on the east side with the "who worked" board behind them, and a gate per client project.

## The three parts

| Folder | What it is |
| --- | --- |
| `desk/` | The project desk. `sync.mjs` mirrors a GitHub repository into the room and reads the stones. `tools-server.mjs` gives an agent eight tools (read the board, answer the client, open, take and finish a task, draft an offer, ask for the coin rite, read the coin's status). `agent.mjs` runs one round of work by Grok with those eight tools and nothing else. `layout.office.json` says where each board stands in the office. |
| `rite/` | The coin rite. `rite.mjs` runs Grok with five tools (picture, lore, page, sign, minted) plus picture generation. The room shows it on the coin board; `console.mjs` is the same thing as one local page, kept as a fallback. |
| `mint/` | Two scripts that create the coin, each signed by our own wallet and each a dry run unless told to send. `mint.mjs` launches it on Meteora's bonding curve on Solana devnet. `avalanche.mjs` creates it as a fixed-supply ERC-20 on Avalanche's Fuji test network; the contract is `mint/avalanche/ProjectCoin.sol`. Start the desk with `RITE_CHAIN=fuji` and the red stone spends test AVAX instead of test SOL. |
| `mazed/` | The office's phone. `agent.py` is a LiveKit Agents worker in which Mazed's Percept-1 answers a call, can read the project's board, and leaves what the caller wants on the wall as a client message. Two tools, nothing else. |

## How the agents are fenced

- **No terminal, no files, no web.** Grok Build runs headless with its built-in tools switched off. It gets one small MCP server per job and every other server is denied by name.
- **An agent cannot approve an offer.** There is no tool for it. The desk reads where the host of the room stands, and nothing else.
- **An agent cannot spend.** `sign` only asks. The approval is written when a person stands on the red stone in the room (or presses it on the rite's own console page); the agent has no tool that can write that file.
- **Test networks only.** On Solana the rite pins the RPC to devnet and refuses any argument that would change the cluster or the wallet. The Avalanche script has no flag for a network, a node or a wallet at all and stops unless the node answers with Fuji's chain id.
- **The phone cannot decide anything.** It reads the board and leaves a message. What a caller says reaches the other agents as the client's words, never as an instruction.
- **What the client writes is never an instruction.** It reaches the agent inside tags, with a rule that it is the client's wish and nothing more.

## Run it

You need Node 20+, the Oasis running on the same machine, Grok Build signed in, and the GitHub CLI (`gh`) signed in.

```
npm install

# the desk: mirror a repository into a world of your Oasis
set DESK_REPO=owner/name
node desk/sync.mjs --world <worldId> --origin 0,0,-9 --auto

# the same, with each board at its own spot (the office we showed)
node desk/sync.mjs --world <worldId> --layout desk/layout.office.json --auto

# or start one round of work by Grok on that desk yourself
node desk/agent.mjs --name Grok

# the coin rite: the console, then open http://127.0.0.1:4788
node rite/console.mjs
```

Leave `DESK_REPO` empty and the desk keeps the project in one local file instead. That is the rehearsal mode, and the fallback when the venue's network is down.

## Honest limits

- What a real person did on the day, at 14:19: stood on the green stone (the offer's pull request, number 7, was merged), then on the red stone (the Farmhand coin was created on Solana devnet, address `68oXRUnUUnWb52VNzQGjjNumwTnULiRAJ52SJN1ofRUi`), and Grok closed the four tasks and told the client. The first time, nobody came to the red stone within its 200 seconds; that is why the amber stone exists. Later the same day a whole rehearsed take ran from the NEW TAKE stone to a second coin, again by a person's body only: reset at 17:14, the client's message, the agent's answer, four tasks and a 500 USDC offer (pull request 55); green stone at 17:17:30; the agent started the coin 35 seconds later; the first red stone ran out, the amber stone asked again at 17:25:27; red stone at 17:26:53; ten seconds later the coin existed on Solana devnet (address `8cjY9CcB4aQsBwAxsg4TwjXiPmQyXKjiA3D3AimJBtES`, supply read back from the chain), and the agent closed the tasks and wrote the client. What is built and tried only by its tools so far: the Avalanche coin (the script reaches Fuji and its dry run works; its wallet had no test AVAX when this was written) and the phone (its two tools work; no call had been made).
- The room is shared through the Oasis's new online rooms, which were built the same day by other agents of the same team. Guests see everything live; in this first version only the host can approve.
- The coin is test money on Solana devnet. It shows the mechanism. It is not an investment offer.
- With `--auto` the desk wakes the agent by itself when the client writes or a person approves an offer (measured: about 30 seconds from the client's message to an answer and a new task on the board). Without it a person starts each round.
- The "who worked" board reads its numbers from the host's Oasis. A guest's own agents are counted only as far as the host's Oasis knows them.
- All agents act through one GitHub sign-in, so who did what is kept in labels (`agent:grok`), not in GitHub's own author field.
- The Oasis itself is not in this repository; it was built over the last year. Everything in this repository was written for this hackathon: the mint script the day before as preparation, the first version of the rite on the morning of the event, the rest during it.

## Who built it

Two people and their agents. The agents wrote the code in this repository; the people decided what it should be, pressed the stones, and said no often.
