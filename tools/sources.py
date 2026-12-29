#!/usr/bin/env python3
"""Who put the tokens there: every dollar of the bill, by the source that filled the context.

ledger.py says what each lever could save; this says what the context is made of. A token is
written once, read again on every later call, and re-written after a cold gap. So each call's
input is split over the segments of its prompt, in order: the first `cache_read` tokens were
read, the rest was written. The parts add up to the bill exactly.

    python tools/sources.py                 # last 7 days
    python tools/sources.py --days 30
    python tools/sources.py --days 0 --project lastro --json

Transcripts give tool results and attachments in characters, not tokens. The rate is fitted on
your own logs, least squares over consecutive warm calls:

    context(n+1) - context(n) = a * output(n) + sum(b_k * characters of kind k) + c * results

On the logs this was written on: R2 0.997 over 80,685 intervals, a = 1.00 (output comes back
whole, thinking included), 0.48 tokens per character of tool output, 46 per result. arXiv
2612.11850 fits the same shape on another agent. The fit is printed: when R2 is low, the split
between sources is not to be trusted (the total still is).

Limits: the first prompt has no itemised prefix, so system prompt, tool definitions and CLAUDE.md
are one line. An attachment counts by the text that was sent (`rendered`), so a list a mod shortened
counts short. An image counts as 1,500 tokens. Prices: MODEL_PRICES in _common.py.
"""
import argparse
import json
import os
import re
import sys
import time
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sessions import subagent_files, transcripts  # noqa: E402
from _common import sheet, ts  # noqa: E402

PREFIX, SUMMARY, OUTPUT = "prefix (system, tools, CLAUDE.md)", "after a cut (summary, handoff)", "model output, carried back"
CATALOGUES = {"deferred_tools_delta": "catalogue: deferred tools", "mcp_instructions_delta": "catalogue: MCP instructions",
              "skill_listing": "catalogue: skills", "agent_listing_delta": "catalogue: agents"}
NOT_SENT = {"prompt_snapshot", "hook_success", "hook_cancelled", "environment",
            "instructions", "compact_file_reference"}     # local records, or already inside the prefix
READS = re.compile(r"^\s*(cd\s+\S+\s*(&&|;)\s*)*(cat|sed -n|head|tail|less|more|type|nl|bat|Get-Content|gc)\b")
# feature -> rate used until the logs say otherwise (tokens per output token, per character, per result). The two for the
# tool list were counted by the API on 1,104 names: 33,620 tokens as Claude Code sends it, 10,546 after catalogo-enxuto.
RATES = {"output token": 1.0, "shell char": 0.48, "Read char": 0.48, "MCP char": 0.49, "other tool char": 0.45,
         "deferred tools char": 0.59, "grouped tools char": 0.41, "MCP instructions char": 0.30, "skills char": 0.35,
         "agents char": 0.50, "definition char": 0.38,
         "other attachment char": 0.25, "user char": 0.42, "tool result": 46.0}
TYPICAL = {"output token": 500.0, "tool result": 1.0}      # size at which one interval weighs as much as the prior; 2000 chars otherwise
IMAGE = 1500


def source_of(name, inp):
    """(line of the report, feature of the fit) for one tool call."""
    if name in ("Bash", "PowerShell"):
        return ("shell: reading files" if READS.match(str((inp or {}).get("command") or "")) else "shell: other"), "shell char"
    if name == "Read":
        return "Read", "Read char"
    if (name or "").startswith("mcp__"):
        browser = re.search(r"chrome|browser|computer", name.split("__")[1], re.I)
        return ("MCP: browser" if browser else "MCP: other"), "MCP char"
    groups = {"Grep": "Grep/Glob", "Glob": "Grep/Glob", "Edit": "Edit/Write", "Write": "Edit/Write", "WebFetch": "web",
              "WebSearch": "web"}
    return groups.get(name, "other tools"), "other tool char"


def text_of(content):
    """(characters, images) of a message or tool_result content."""
    if isinstance(content, str):
        return len(content), 0
    blocks = [b for b in content or [] if isinstance(b, dict)]
    return sum(len(b.get("text") or "") for b in blocks), sum(b.get("type") == "image" for b in blocks)


def stored(a):
    """Characters of an attachment in a log that kept no `rendered` text (Claude Code before 2.1.289)."""
    body = a.get("content") or a.get("addedLines") or a.get("addedBlocks") or {k: v for k, v in a.items() if k != "type"}
    return len(body if isinstance(body, str) else json.dumps(body, ensure_ascii=False))


def timeline(path, seen):
    """Calls and what entered the context between them, in file order. A call copied by a resume is marked `dup`."""
    out, by_id, tools = [], {}, {}
    with open(path, encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            head = raw[:80]
            if "api-request" in head or "data-flow" in head or not ('"assistant"' in raw or '"user"' in raw or '"attachment"' in raw):
                continue
            try:
                d = json.loads(raw)
            except ValueError:
                continue
            t, m = d.get("type"), d.get("message") or {}
            if t == "assistant" and m.get("usage"):
                u, key = m["usage"], m.get("id")
                c = by_id.get(key)
                if c is None:
                    cc = u.get("cache_creation") or {}
                    cw, w5 = u.get("cache_creation_input_tokens") or 0, cc.get("ephemeral_5m_input_tokens") or 0
                    c = by_id[key] = {"ts": d.get("timestamp", ""), "model": m.get("model", ""), "input": u.get("input_tokens") or 0,
                                      "w5": w5, "w1": cw - w5, "cr": u.get("cache_read_input_tokens") or 0, "out": 0, "dup": key in seen}
                    c["ctx"] = c["input"] + cw + c["cr"]
                    seen.add(key)
                    if c["ctx"]:
                        out.append(("call", c))
                c["out"] = max(c["out"], u.get("output_tokens") or 0)
                for b in m.get("content") or []:
                    if isinstance(b, dict) and b.get("type") == "tool_use":
                        tools[b.get("id")] = source_of(b.get("name"), b.get("input"))
            elif t == "user":
                content = m.get("content")
                results = [b for b in content if isinstance(b, dict) and b.get("type") == "tool_result"] if isinstance(content, list) else []
                for b in results:
                    line, feature = tools.get(b.get("tool_use_id"), ("other tools", "other tool char"))
                    chars, images = text_of(b.get("content"))
                    out.append(("item", (line, feature, chars, images, 1)))
                if not results:
                    chars, images = text_of(content)
                    out.append(("item", ("user text", "user char", chars, images, 0)))
            elif t == "attachment":
                a = d.get("attachment") or {}
                kind = str(a.get("type"))
                if kind in NOT_SENT:
                    continue
                if kind == "deferred_tools_record":       # ToolSearch answers with names; the definitions it loaded are here
                    size = len(json.dumps(a.get("entries") or [], ensure_ascii=False))
                    out.append(("item", ("loaded by ToolSearch", "definition char", size, 0, 0)))
                    continue
                chars = sum(text_of(x.get("content"))[0] for x in d["rendered"]) if d.get("rendered") else stored(a)
                line = CATALOGUES.get(kind) or ("hook context" if kind == "hook_additional_context" else "other attachments")
                feature = line.split(": ")[1] + " char" if kind in CATALOGUES else "other attachment char"
                if kind == "deferred_tools_delta" and d.get("textRewritten"):
                    feature = "grouped tools char"
                out.append(("item", (line, feature, chars, 0, 0)))
    return out


def fit(files):
    """Ridge least squares towards RATES, dropping outliers: with few intervals the prior stands."""
    names = list(RATES)
    prior = [RATES[n] for n in names]
    rows = []
    for tl in files:
        prev, x, ok = None, None, False
        for kind, v in tl:
            if kind == "item":
                if x is not None:
                    x[names.index(v[1])] += v[2]
                    x[-1] += v[4]
                    ok = ok and not v[3]
                continue
            if x is not None and ok and v["cr"] >= 0.97 * prev["ctx"] - 3000 and 0 < v["ctx"] - prev["ctx"] < 60000:
                x[0] = prev["out"]
                rows.append((x, v["ctx"] - prev["ctx"]))
            prev, x, ok = v, [0.0] * len(names), True
    rates, kept, r2 = prior, rows, 0.0
    for _ in range(4 if rows else 0):
        n = len(names)
        A = [[0.0] * n for _ in range(n)]
        b = [0.0] * n
        for i, name in enumerate(names):
            w = TYPICAL.get(name, 2000.0) ** 2
            A[i][i], b[i] = w, w * prior[i]
        for x, y in kept:
            nz = [i for i in range(n) if x[i]]
            for i in nz:
                b[i] += x[i] * y
                for j in nz:
                    A[i][j] += x[i] * x[j]
        rates = solve(A, b)
        res = [y - sum(r * v for r, v in zip(rates, x)) for x, y in rows]
        sd = (sum(e * e for e in res) / len(res)) ** 0.5
        keep = [k for k, e in enumerate(res) if abs(e) <= max(600.0, 2.5 * sd)]
        kept = [rows[k] for k in keep]
        mean = sum(y for _, y in kept) / len(kept)
        r2 = 1 - sum(res[k] ** 2 for k in keep) / (sum((y - mean) ** 2 for _, y in kept) or 1.0)
    return dict(zip(names, rates)), r2, len(rows), len(kept)


def solve(A, b):
    """Gaussian elimination with partial pivoting; A is small and positive definite."""
    n = len(b)
    M = [row[:] + [b[i]] for i, row in enumerate(A)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        M[c], M[p] = M[p], M[c]
        for r in range(c + 1, n):
            f = M[r][c] / M[c][c]
            for k in range(c, n + 1):
                M[r][k] -= f * M[c][k]
    x = [0.0] * n
    for r in range(n - 1, -1, -1):
        x[r] = (M[r][n] - sum(M[r][k] * x[k] for k in range(r + 1, n))) / M[r][r]
    return x


def attribute(tl, rates, since, acc):
    """Walk one transcript, carrying the context as (source, tokens) segments, and bill each call to them."""
    segs, pend, prev = [], [], None
    for kind, v in tl:
        if kind == "item":
            line, feature, chars, images, results = v
            pend.append((line, max(0.0, chars * rates[feature] + results * rates["tool result"]) + images * IMAGE))
            continue
        ctx, est = v["ctx"], sum(t for _, t in pend)
        if prev is None:
            k = min(1.0, 0.95 * ctx / est) if est else 1.0
            old, new = [], [(PREFIX, ctx - est * k)] + [(s, t * k) for s, t in pend]
        elif ctx < 0.75 * prev["ctx"]:
            old, new = [], [(PREFIX, min(ctx, segs[0][1])), (SUMMARY, max(0.0, ctx - segs[0][1]))]
        else:
            delta = ctx - prev["ctx"]
            old = segs if delta >= 0 else shrink(segs, ctx)
            new = [(s, t * delta / est) for s, t in pend] if delta > 0 and est else [("not explained", max(0, delta))]
        if not v["dup"] and v["ts"] >= since:
            p, side = sheet(v["model"], ctx), acc["side"]
            written = v["w5"] * p["cw5m"] + v["w1"] * p["cw1h"] + v["input"] * p["input"]
            rate, left = written / max(1, ctx - v["cr"]), v["cr"]
            broke = prev is not None and old and v["cr"] < 0.9 * prev["ctx"] - 2000
            for group, first in ((old, False), (new, True)):
                for s, t in group:
                    r = min(t, max(0.0, left))
                    left -= r
                    a = side["sources"][s]
                    a["read"] += r * p["cr"]
                    a["first" if first else "rewrite"] += (t - r) * rate
                    a["tokens"] += t if first else 0.0
            side["calls"] += 1
            side["out"] += v["out"] * p["out"]
            side["usd"] += written + v["cr"] * p["cr"] + v["out"] * p["out"]
            if broke:
                gap = (ts(v["ts"]) - ts(prev["ts"])).total_seconds()
                side["breaks"]["gap > 60 min" if gap > 3600 else "model changed" if v["model"] != prev["model"]
                               else "gap 5-60 min" if gap > 300 else "other (< 5 min)"] += 1
        segs = [x for x in old + new if x[1] > 0] or [(PREFIX, 0.0)]
        prev, pend = v, [(OUTPUT, v["out"] * rates["output token"])]


def shrink(segs, ctx):
    """The prompt lost a few tokens without a cut (an image dropped, a reminder gone): take them off the tail."""
    out, room = [], ctx
    for s, t in segs:
        out.append((s, min(t, max(0.0, room))))
        room -= t
    return out


def new_side():
    return {"usd": 0.0, "out": 0.0, "calls": 0, "breaks": Counter(),
            "sources": defaultdict(lambda: {"first": 0.0, "read": 0.0, "rewrite": 0.0, "tokens": 0.0})}


def report(side):
    rows = [{"source": s, "usd": a["first"] + a["read"] + a["rewrite"], "first_write_usd": a["first"], "read_usd": a["read"],
             "rewrite_usd": a["rewrite"], "new_tokens": round(a["tokens"])} for s, a in side["sources"].items()]
    return {"usd": side["usd"], "calls": side["calls"], "generated_output_usd": side["out"], "breaks": dict(side["breaks"]),
            "sources": sorted((r for r in rows if r["usd"] > 0), key=lambda r: -r["usd"])}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=float, default=7, help="calls of the last N days (0 = all)")
    ap.add_argument("--project", default=None, help="only projects whose folder name contains this")
    ap.add_argument("--no-subagents", action="store_true", help="read the parent transcripts only")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    cut = time.time() - a.days * 86400 if a.days else 0
    since = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(cut)) if a.days else ""
    seen, sides = set(), {"main": [], "subagents": []}
    for path in transcripts(a.project, 0):
        for kind, files in (("main", [path]), ("subagents", [] if a.no_subagents else subagent_files(path))):
            sides[kind] += [timeline(p, seen) for p in files if os.path.getmtime(p) >= cut]
    rates, r2, n, kept = fit(sides["main"] + sides["subagents"])
    out = {"fit": {"r2": round(r2, 4), "intervals": n, "kept": kept, "tokens_per": {k: round(v, 3) for k, v in rates.items()}}}
    for kind, tls in sides.items():
        acc = {"side": new_side()}
        for tl in tls:
            attribute(tl, rates, since, acc)
        out[kind] = report(acc["side"])
    if not out["main"]["calls"] and not out["subagents"]["calls"]:
        sys.exit("no API calls in the last %g days under the transcripts folder" % a.days)
    if a.json:
        print(json.dumps(out, indent=1))
        return
    print("fit on your logs: R2 %.3f over %d of %d intervals; tokens per %s" % (
        r2, kept, n, ", ".join("%s %.2f" % (k, v) for k, v in rates.items())))
    for kind in sides:
        s = out[kind]
        if not s["calls"]:
            continue
        print("\n%s: US$ %.2f at list prices, %d calls | %s" % (kind, s["usd"], s["calls"], ", ".join(
            "%d x %s" % (v, k) for k, v in sorted(s["breaks"].items(), key=lambda x: -x[1])) or "no cache break"))
        print("  %-36s %9s %6s | %7s %7s %7s | %s" % ("source", "US$", "share", "1st wr", "reads", "re-wr", "new tokens"))
        print("  %-36s %9.2f %5.1f%% |" % ("output, as generated", s["generated_output_usd"], 100 * s["generated_output_usd"] / s["usd"]))
        for r in s["sources"]:
            print("  %-36s %9.2f %5.1f%% | %6.1f%% %6.1f%% %6.1f%% | %7.2fM" % (
                (r["source"], r["usd"]) + tuple(100 * r[k] / s["usd"] for k in ("usd", "first_write_usd", "read_usd", "rewrite_usd"))
                + (r["new_tokens"] / 1e6,)))


if __name__ == "__main__":
    main()
