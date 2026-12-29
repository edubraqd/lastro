# Lastro

**The receipt behind your Claude Code bill — and the brake on its most
expensive part.**

*Português: [LEIAME.md](LEIAME.md).*

## What makes you spend more than you need

Measured on 674 real sessions from one user (not an estimate):

1. **Every message re-sends the whole conversation.** In a long session the
   average call re-sends ~320k tokens. Re-reading that history is **62% of
   the bill**. What you type is a sliver; what weighs is everything before it.
2. **Stepping away for more than an hour costs a rebuild.** The cache lives
   1 hour. A longer gap forces Claude to re-write the entire conversation
   **93–97% of the time**; under 20 minutes, 1–7%. Those re-writes are **80%
   of everything spent on cache writes**. Switching model or resuming an old
   session (`--resume`) does the same.
3. **Letting the session grow without clearing.** Session length moves the
   bill more than anything else: at 200k tokens, every reply re-sends 200k
   tokens. And an instruction given early can fall out of what Claude still
   sees — Lastro measures that instead of guessing (the top line, below).

The fix is simple and nobody does it at the right moment: **before leaving,
save a summary of what was done and clear the conversation (`/clear`)**. When
you come back, Claude reads the summary instead of re-reading everything.
Above 200k tokens Lastro does it for you; below that, before leaving, ask
Claude to write the handoff to `.claude/handoff-<session>.md` (the canary
line's TRIP clause names the exact path; with `CANARY=0` there is no such
line, so name the file yourself: `handoff-` + the first 8 hex of the session
id) and then `/clear`.

## What Lastro does on your screen

Four small automations (hooks) that run inside Claude Code:

| when | what you see |
|---|---|
| the conversation passes 200k tokens | Claude writes a summary of the work to `.claude/handoff-<session>.md` before stopping. The essentials are kept (about 60 lines); the full transcript stays in `~/.claude/projects` and the next session is told where it is when the summary is loaded. |
| it passes 200k | Claude finishes what you asked without opening new fronts, and in every reply asks you for `/clear` before the next task. |
| it passes 300k in the middle of a reply | Claude stops at the next closed step (a tool result already in, no edit half-done), writes the summary and asks for `/clear`. |
| you `/clear` or open a new session | after `/clear`, the newest summary this same session wrote that can still be loaded — less than 72 h old (`HANDOFF_HOURS`), not loaded before — enters on its own and work resumes where it stopped. A new session takes no summary from another session, so two sessions open in the same project do not pick up each other's work; the only exception is a terminal session that has already exited, whose summary the next terminal session resumes. A handoff file that arrived by `git clone` or copy is skipped, and does not hide an older one of yours. If a summary exists but could not be loaded, Claude is told so and why, and does not read it unless you ask. |
| every reply after that | the first line is `**Lastro · t3 · ctx ok**`: the number goes up each reply and `ok / aging / thin` says whether Claude still remembers the decisions. If the line **disappears**, it already forgot — time to `/clear`. |
| Claude reads half a file | it is told how many lines remain, so it does not start over. |

None of them sends data off your machine.

## Install (3 steps)

Needs [Node.js](https://nodejs.org) and [Python 3.8+](https://www.python.org)
installed — both are "download, next, next".

```bash
git clone https://github.com/edubraqd/lastro
```
```bash
cd lastro
```
```bash
python hooks/install.py
```

Done. Close and reopen Claude Code. To put your name on the top line, add to
`~/.claude/settings.json`:

```json
"env": { "CANARY_NAME": "YourName" }
```

(`"CONTEXT_LANG": "pt"` switches the messages to Portuguese.) Uninstall:
`python hooks/install.py --uninstall` (add `--project .` for a project install).
It leaves `~/.claude/.context-peaks.json`, each project's `.claude/handoff-*.md`
and `settings.json.bak` (your settings from before the first install); delete
them by hand for a clean slate. See what would change first: `--dry-run`.

## Clear + Segue button

![Band with the Clear + Segue and Só clear buttons, handoff state and context](mods/clear-segue/docs/botao-padrao.png)

A button above the message box: one click writes the handoff, runs `/clear` and
sends "segue" (carry on). It works without the rest of Lastro. At the Claude
Code prompt, in a terminal:

```
/plugin install clear-segue --marketplace edubraqd/lastro
```

What each button does, the other way to install and the limits (in Portuguese,
as are the texts the button sends):
[mods/clear-segue/README.md](mods/clear-segue/README.md).

## How much you spent

```bash
python tools/ledger.py
```

Reads the logs Claude Code already keeps on your machine
(`~/.claude/projects`) and prints, in API list-price dollars, how much was
history, how much was rebuilds after a gap, how much each habit above cost.
Writes nothing, sends nothing. On a subscription the number is quota, not
cash — but the proportions are the same.

---

## For engineers

| start here | |
|---|---|
| [SAVINGS.md](SAVINGS.md) | every lever, its evidence, and its US$ on real logs — ceilings labelled as ceilings |
| [AUDIT.md](AUDIT.md) | where each number comes from and how to re-derive it from the raw transcripts |
| [AGENTS.md](AGENTS.md) | the operational summary for a coding agent: eight rules, one paste-able block |
| [report/](report/) | the write-ups with method and n |
| [experiments/](experiments/) | the A/B harness, with its raw runs |

## What was found

- **Cache reads are ~62% of the bill, cache writes ~30%, output ~8%.** The
  average call re-sends ~320k tokens; ~80k is the fixed prefix (system prompt,
  CLAUDE.md, tool schemas) and the rest is conversation history. Trimming
  CLAUDE.md moves ~0.2% per 1k tokens. Session length moves everything.
- **80% of all cache writes come from a few large re-writes**, not steady
  growth: an idle gap over 60 min (the 1h TTL) breaks the cache 93–97% of
  the time; under 20 min, 1–7%. Resume and model switch re-write the whole
  history behind a 49k shared prefix. Changing the effort level mid-session
  re-writes it 31% of the time. About half of the 80% was a client bug that
  stopped reproducing after 2.1.237.
- **A cache hit refreshes the 1h TTL, and a blind keep-alive pinger still
  loses money** (−0.8% over real idle gaps: most long gaps are overnight).
  Handoff + `/clear` before leaving is the version of that lever that pays.
- **A full configuration (CLAUDE.md + memory + hooks + overrides) was 100%
  vs 92% accurate, made 40% fewer calls, and cost US$0.10 more per
  one-task session** — the 21k prefix it writes on every new session, which
  is never served from another session's cache. Break-even ~3 tasks/session. **Caveat (20/09):** every config-arm run also received a 3,834-char live handoff from the SessionStart hook (24/24; bare 0/24), so the arm measured the hook as well as the settings — treat these numbers as not clean ([report](report/ab-config-vs-bare.md#caveat-2026-09-20-the-config-arm-was-contaminated)).
- **Installed all at once, the package cut the real bill 45% per call and
  58% per day** on the five days after 14/09 vs the fourteen before (context
  per call 262k → 134k, calls above 200k 64% → 13%, autocompact 17 → 0). A
  step on the install day with calls/day flat; nearly all of it is the cap
  + handoff, not settings. [report/usage-real-2026-09-17.md](report/usage-real-2026-09-17.md).
- **The session `.jsonl` overstates usage 1.7×** unless you dedup by
  `(message.id, requestId)` — one line per content block, same `usage` on each.
- `skillOverrides` saves 4.5% of the prefix (~2.7k tokens/call); plugin skills
  ignore it. `CLAUDE_CODE_COLD_COMPACT` is dead code in 2.1.270. The main
  thread is 1h-cached on 100% of writes and subagents 5m on 100%; the TTL
  settings do nothing useful here. Terse-output prompting cuts output 8%,
  and output is 8% of cost.

Write-ups: [report/cache-forensics.md](report/cache-forensics.md) (filed as
[anthropics/claude-code#94177](https://github.com/anthropics/claude-code/issues/94177)),
[report/cache-forensics-followup.md](report/cache-forensics-followup.md),
[report/findings.md](report/findings.md) (everything else, with method and n),
[report/ab-config-vs-bare.md](report/ab-config-vs-bare.md) (the A/B).

## Measure your own sessions

Python 3.8+, stdlib only. Reads `~/.claude/projects/*/*.jsonl` (or
`$CLAUDE_CONFIG_DIR/projects`); writes nothing.

```bash
python tools/ledger.py                   # the SAVINGS table on your transcripts
python tools/before_after.py --split 2026-09-14 --daily   # did a change on day X move the bill? (report/usage-real-2026-09-17.md)
python tools/sources.py --days 7         # who put the tokens in the context: prefix, tool catalogues, model output, tool results
python tools/sessions.py                 # per-session usage, dedup, cost split
python tools/sessions.py --last 0 --min-calls 5
python tools/breaks.py                   # cache breaks classified: ttl / prune / resume / ...
python tools/ttl.py --last 0             # break rate by idle gap
python tools/rewrites.py --last 0        # full re-writes with no gap: what changed before the history
python tools/first_call.py               # first call per session: what a warm start reads from other sessions (anthropics/claude-code#93499; our #94417 was closed as a duplicate of it)
python tools/diverge.py                  # proxy log: for each break, the first byte that differs from the call before
python tools/issues.py --top 40          # GitHub: claude-code issues on cache/context/cost, ranked by reactions (needs GITHUB_TOKEN or gh)
```

`tools/cache-proxy.py` is a local proxy that logs per-call usage from the API
response and keeps every request body (for `diverge.py`). Its keep-alive
ping is measured to refresh the TTL and measured to be net negative when run
blind — read findings §3 before switching it on. Launch through it with
`tools/wrap-cache.sh` or `tools/wrap-cache.ps1`.

## Run the A/B on your project

```bash
cd experiments/ab-config-vs-bare
cp tasks.example.py tasks.py             # 5-8 tasks from your project, with oracles
python run.py --project /path/to/repo --reps 3 --workers 3   # ~US$12 quota for 48 Opus runs
python judge.py && python analyze.py && python decomp.py
```

[experiments/ab-config-vs-bare/README.md](experiments/ab-config-vs-bare/README.md)
explains the design choices; `data/` holds the 48 runs of 2026-09-14.

## Hooks

Node.js, no dependencies. They act on the mechanisms above instead of on a
global token counter.

| hook | event | does |
|---|---|---|
| `context-guard.js` | UserPromptSubmit, PostToolUse (`*`) | reads the context of the last call from the transcript; above `CONTEXT_LIMIT` (200k) tells the model, every turn, to finish and ask for `/clear`. As PostToolUse it covers the middle of one long turn, which no prompt or Stop hook sees (measured 30/09-03/10: single prompts ran 139-172 calls and reached 846k): below the limit it does nothing, above it warns once and again after each 50k of change. Mid-turn it has two levels: past `CONTEXT_LIMIT` the model may still finish the request, without opening new fronts; at `CONTEXT_HARD_LIMIT` (300k, never below `CONTEXT_LIMIT`) it stops at the next closed unit. Until 09/10 the 200k limit itself cut the turn: 135 turns in 04-09/10 ended a median 4 calls after the warning, and 44% of the next prompts were "segue"/"continue"; before the mid-turn guard (20/09-02/10), 86% of the turns that crossed 200k finished on their own below 300k. Right after `/compact` the size is unknown until the next call (the summary's token count is not the context), so it stays quiet for that one prompt. Records per-session peaks in `~/.claude/.context-peaks.json`; a peaks file it cannot read or write is left alone (the warning still goes out; the failure is one line on stderr). |
| `batch-eviction.js` | Stop | above `EVICTION_LIMIT` (200k; 150k until 09/10), once per session, holds the stop and makes the model write a handoff to `<project root>/.claude/handoff-<session>.md` (`CLAUDE_PROJECT_DIR`, not the folder the session has `cd`-ed into). |
| `handoff-load.js` | SessionStart (`startup\|clear`) | after `/clear` or a new session, walks the handoffs from newest to oldest and injects the first one it can load (< `HANDOFF_HOURS`, 72; `0` turns the handoff off for e.g. a batch of `claude -p` runs; written by a session that ran on this machine and shares the starting session's lineage; not loaded before). The lineage comes from `lineage()` in `common.js`: `host:` + `CLAUDE_CODE_HOST_SESSION_ID` in the desktop app, where `/clear` starts a new CLI process with source `startup` but keeps the `local_` session id, and `pid:` + `CLAUDE_PID` in a terminal, where `/clear` keeps the process (both measured 15/10); `context-guard.js` and `batch-eviction.js` write it as `lineage` into `.context-peaks.json`. A new session takes no handoff from a sibling; the only exception is a new terminal session, which may load the handoff of a terminal session whose pid has exited (before this, on 15/10, with four desktop sessions in one project, every `/clear` and every new session took the newest handoff not loaded yet, whoever wrote it, and the session that wrote it got another one on its own `/clear`). A record without `lineage`, written before the check, is not delivered to a session that has one; a session without a lineage (an older CLI) keeps the old rule: the newest not loaded yet. Sessions that start in the same instant take turns through a lock file next to `.context-peaks.json` (measured before it: one file reached 2-6 of 28 parallel starts). The file is looked for under `CLAUDE_PROJECT_DIR/.claude`, the root the session started in, because stdin `cwd` follows the Bash tool's `cd` (before this, 45 of 213 handoffs on one machine were written into a subfolder and 26 never loaded). A foreign or already-loaded file does not hide an older one of yours; a file that exists but was not loaded is named to the model, with the reason. The load is recorded (by the file's mtime, in `.context-peaks.json`) before the text goes in: if the mark cannot be written, nothing is injected and the next `/clear` tries again. The text goes in as a `<handoff>` file (first 12000 chars; a note after the block gives the path to the rest) the model is told to check against the working tree. Then it installs a **context canary**: a byte-stable first line (`**Lastro · t<N> · ctx ok**`) that disappears when the instruction has fallen out of context; the canary never depends on the handoff. |
| `read-recovery.js` | PostToolUse (Read) | when a `Read` had a `limit`, tells the model how many lines remain and the offset to continue from. |

Install (references the checkout in place, so `git pull` updates them):

```bash
git clone https://github.com/edubraqd/lastro
cd lastro
python hooks/install.py --dry-run      # shows the resulting settings.json
python hooks/install.py                # ~/.claude/settings.json (settings.json.bak = the file before Lastro; a reinstall keeps it)
python hooks/install.py --project .    # or a project's .claude/settings.json
python hooks/install.py --uninstall [--project .]
```

Knobs, as environment variables or under `"env"` in settings.json:
`CONTEXT_LANG=pt` (Portuguese strings), `CONTEXT_LIMIT`, `CONTEXT_HARD_LIMIT`, `EVICTION_LIMIT`,
`HANDOFF_HOURS`, `CANARY=0` (also removes the only place the model is told
the handoff path below 200k), `CANARY_NAME`.

Why a handoff file and not `/compact`: a pruned history with a short summary
of what was done beat both the full history and a full-history summary on
cost, at equal or better accuracy, in Microsoft's "Less Context, Better
Agents" (arXiv 2606.10209). The canary is from
[JuliusBrussee/skills](https://github.com/JuliusBrussee/skills); batch
eviction from TokenPilot (arXiv 2606.17016). See findings §11.

A cost to know: a `UserPromptSubmit` hook that returns `additionalContext`
correlates with a full prefix re-write on 0.8% of user turns vs 0.06% without
(current versions). `context-guard.js` only speaks above the limit for that
reason.

## Tests

```bash
python -m unittest discover -s tests -v
```

`tests/test_tools.py` runs every tool against a synthetic transcript
(`tests/fixture.py`: duplicated content blocks, a resume copy, one cache break
of each kind) and checks the dedup, the classifier, and the numbers each
tool prints — including under a `cp1252` console. `tests/test_hooks.py` runs
the four hooks and the installer (needs `node`). Both use a temporary
`CLAUDE_CONFIG_DIR` and touch nothing under `~/.claude`. CI runs the suite on
Ubuntu and Windows, Python 3.8 and 3.12.

## Caveats

One user, one machine, mostly long sessions with the 1M window on. The shares
will differ for you; the mechanisms (TTL, prune, resume, jsonl duplication)
will not. Claude Code's source is not public: "microcompact" behaviour is
inferred from usage deltas and strings in the binary. Cost figures are
API-equivalent at list prices; on a subscription they are quota, not cash.
The A/B is n = 3 per cell on one project: it signs the direction of every
row, it does not size the effect for you.

## License

MIT.
