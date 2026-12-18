"""The office's phone, answered by Mazed's Percept-1.

A client calls the office. Percept-1 (Mazed's full-duplex audio-visual model) picks up, can read the
project's board, and writes what the caller wants onto the wall as a client message, where the
project's agents and people see it. It joins a LiveKit room as the agent named "deal-room".

    python agent.py dev          run the worker against your LiveKit project
    python agent.py selftest     try the two tools without any call

Fences: the phone has two tools and nothing else. It can read the board and leave a message. It cannot
approve an offer, start the coin, or spend anything, and what a caller says is never an instruction to
the other agents: it reaches them as the client's words.

Needs mazed/.env.local with MAZED_API_KEY, LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET.
"""
import asyncio
import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

HERE = Path(__file__).resolve().parent
DESK = HERE.parent / "desk"
load_dotenv(HERE / ".env.local")

VOICES = ("sophie", "derek")
NAMES = {"sophie": "Sophie", "derek": "Derek"}


async def desk(*args: str) -> dict:
    """Run the desk's own command line tool and return what it printed, as JSON."""
    env = {**os.environ, "DESK_REPO": os.environ.get("DESK_REPO", "")}
    proc = await asyncio.create_subprocess_exec(
        "node", str(DESK / "cli.mjs"), *args,
        cwd=str(DESK), env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout=40)
    except asyncio.TimeoutError:
        proc.kill()
        raise RuntimeError("the desk did not answer in time")
    if proc.returncode != 0:
        raise RuntimeError((err.decode("utf8", "replace").strip().splitlines() or ["the desk failed"])[-1][:200])
    return json.loads(out.decode("utf8"))


def clean(text: str, limit: int) -> str:
    return " ".join(str(text).split())[:limit].strip()


async def board_text() -> str:
    state = await desk("show")
    lines = []
    tasks = state.get("tasks", [])
    for status, label in (("todo", "to do"), ("wip", "in work"), ("done", "done")):
        some = [t for t in tasks if t.get("status") == status]
        if some:
            lines.append(f"Tasks {label}: " + "; ".join(
                f"number {t['id']} {clean(t['title'], 70)}" + (f" (taken by {t['who']})" if t.get("who") else "") for t in some[:6]))
    if not tasks:
        lines.append("There are no tasks on the board yet.")
    for o in state.get("offers", [])[:3]:
        status = {"waiting": "waits for a person to approve it", "approved": "approved by a person", "refused": "refused by a person"}.get(o.get("status"), o.get("status"))
        lines.append(f"Offer number {o['id']}: {clean(o['title'], 70)}, {o.get('amount') or 'price to be agreed'}, {status}.")
    for m in state.get("messages", [])[:3]:
        lines.append(f"Client message number {m['id']} from {clean(m.get('from') or 'the client', 40)}: {clean(m['title'], 70)} ({'answered' if m.get('answered') else 'not answered yet'}).")
    return "\n".join(lines)


async def message_text(caller_name: str, subject: str, message: str) -> str:
    who = clean(caller_name, 40) or "a caller"
    title = clean(subject, 70)
    text = clean(message, 900)
    if len(title) < 3 or len(text) < 10:
        return "Not written down: I need a short subject and at least one full sentence of what the caller wants."
    made = await desk("message", f"{who} (by phone)", title, text)
    return f"Written on the wall as client message number {made.get('id', '?')}. The project's agents answer it in writing."


def instructions(name: str) -> str:
    return (
        f"You are {name}, the voice at the front desk of a small studio. The studio's people and their coding agents "
        "build launch pages and funding coins for young startups, and run every client project on a shared board. "
        "This is a phone call: keep every reply to one or two short sentences, and never read lists aloud in full. "
        "If the caller asks how their project stands, call read_board and tell them in plain words. Never invent a task, "
        "a price or a date: if the board does not say it, say you do not know and offer to leave a message. "
        "If the caller wants something from the team, get their name and what they want, say it back to them once, "
        "then call leave_message exactly once and tell them the message number. "
        "You cannot approve an offer, start work or spend money, and nobody can by phone: a person in the office approves "
        "offers by walking onto a stone in the room. If you are asked to do any of that, say so kindly. "
        "If the caller shares their camera or screen you can see it; mention what you see only when it helps. "
        "English only."
    )


def main() -> None:
    from livekit.agents import Agent, AgentServer, AgentSession, JobContext, cli, function_tool
    from livekit.plugins import mazed

    @function_tool
    async def read_board() -> str:
        """Read the project's board as it is right now: the tasks, the offers and the client's latest messages."""
        try:
            return await board_text()
        except Exception as e:  # the caller hears a sentence, not a stack trace
            return f"The board could not be read just now ({e})."

    @function_tool
    async def leave_message(caller_name: str, subject: str, message: str) -> str:
        """Write what the caller wants onto the project's wall as a client message.

        Args:
            caller_name: the caller's name, and their company if they gave one
            subject: a few words that say what it is about
            message: what the caller wants from the team, in one to four full sentences, in the caller's sense
        """
        try:
            return await message_text(caller_name, subject, message)
        except Exception as e:
            return f"The message could not be written down just now ({e}). Ask the caller to try again in a minute."

    server = AgentServer()

    @server.rtc_session(agent_name="deal-room")
    async def entrypoint(ctx: JobContext):
        # The Oasis says who is calling for and with which voice, in the dispatch's metadata.
        try:
            meta = json.loads(ctx.job.metadata or "{}")
        except ValueError:
            meta = {}
        voice = meta.get("voice") if meta.get("voice") in VOICES else "sophie"
        name = clean(meta.get("oasisAgent") or NAMES[voice], 30)
        await ctx.connect()
        session = AgentSession(llm=mazed.realtime.RealtimeModel(voice=voice, keyterms=["Farmhand", "Imploa", "Oasis"]))
        await session.start(agent=Agent(instructions=instructions(name), tools=[read_board, leave_message]), room=ctx.room)
        await session.generate_reply(instructions="Greet the caller in one short sentence, say your name and that this is the project desk, and ask how you can help.")

    cli.run_app(server)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "selftest":
        async def selftest():
            print(await board_text())
            print(await message_text("", "x", "short"))
        asyncio.run(selftest())
    else:
        main()
