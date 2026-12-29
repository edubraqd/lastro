#!/usr/bin/env python3
"""tools/sources.py: every dollar of the bill, by the source that filled the context.

    python -m unittest tests.test_sources -v
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from test_tools import run_tool  # noqa: E402

MODEL = "claude-opus-5-6"
PER_CHAR, PER_RESULT, PREFIX = 0.5, 40, 60000
NAMES = ["mcp__server__tool_number_%04d" % i for i in range(400)]
CATALOGUE = 8000     # chars of the deferred-tools attachment at the start, sent at 0.59 tokens/char


def call(mid, ctx, content=(), read=0):
    u = {"input_tokens": 2, "cache_read_input_tokens": read, "cache_creation_input_tokens": ctx - read - 2, "output_tokens": 10}
    return {"type": "assistant", "message": {"id": mid, "model": MODEL, "usage": u, "content": list(content)}}


class SourcesTest(unittest.TestCase):
    """One synthetic session whose context grows by a known rule: output + 0.5/char + 40 per result."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="ccf-src-")
        proj = os.path.join(cls.tmp, "claude", "projects", "D--proj-p")
        os.makedirs(proj)
        rows, cls.usd, cls.out_usd, prev, minute = [], 0.0, 0.0, 0, 0

        def ts():
            return "2026-12-28T%02d:%02d:00.000Z" % (8 + minute // 60, minute % 60)

        def add(d):
            rows.append(dict(d, timestamp=ts(), version="2.1.358"))
        add({"type": "attachment", "attachment": {"type": "deferred_tools_delta", "content": "x" * CATALOGUE}})
        add({"type": "user", "message": {"role": "user", "content": "do the thing"}})
        ctx = PREFIX + int(0.59 * CATALOGUE)
        for i in range(40):
            minute += 90 if i == 30 else 1        # call 30 comes back after the cache expired
            out = 200 + 37 * (i % 9)
            cold = i in (0, 30)
            read = 0 if cold else prev
            u = {"input_tokens": 2, "cache_read_input_tokens": read, "cache_creation_input_tokens": ctx - read - 2,
                 "cache_creation": {"ephemeral_1h_input_tokens": ctx - read - 2, "ephemeral_5m_input_tokens": 0},
                 "output_tokens": out}
            name, inp = (("Read", {"file_path": "a.py"}) if i % 3 else ("Bash", {"command": "sed -n 1,80p a.py" if i % 2 else "git log"}))
            add({"type": "assistant", "requestId": "r%d" % i, "message": {
                "id": "m%d" % i, "model": MODEL, "usage": u, "content": [{"type": "tool_use", "id": "t%d" % i, "name": name, "input": inp}]}})
            cls.usd += (2 * 4 + (ctx - read - 2) * 8 + read * 0.20 + out * 20) / 1e6
            cls.out_usd += out * 20 / 1e6
            chars = 400 + 1300 * (i % 7)
            add({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "t%d" % i, "content": "y" * chars}]}})
            prev, ctx = ctx, ctx + out + int(PER_CHAR * chars) + PER_RESULT
        with open(os.path.join(proj, "s.jsonl"), "w", encoding="utf-8") as fh:
            fh.write("".join(json.dumps(r) + "\n" for r in rows))
        cls.cfg = os.path.join(cls.tmp, "claude")
        r = run_tool("sources.py", "--days", "0", "--json", cfg=cls.cfg)
        assert r.returncode == 0, r.stderr
        cls.d = json.loads(r.stdout)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_sources_add_up_to_the_bill(self):
        m = self.d["main"]
        self.assertAlmostEqual(m["usd"], self.usd, places=6)
        self.assertAlmostEqual(m["generated_output_usd"], self.out_usd, places=6)
        self.assertAlmostEqual(sum(s["usd"] for s in m["sources"]) + m["generated_output_usd"], self.usd, places=6)

    def test_fit_recovers_the_rule(self):
        f = self.d["fit"]
        self.assertGreater(f["r2"], 0.99)
        self.assertAlmostEqual(f["tokens_per"]["output token"], 1.0, delta=0.05)
        self.assertAlmostEqual(f["tokens_per"]["Read char"], PER_CHAR, delta=0.03)

    def test_each_source_is_named(self):
        s = {x["source"]: x for x in self.d["main"]["sources"]}
        for name in ("prefix (system, tools, CLAUDE.md)", "model output, carried back", "catalogue: deferred tools",
                     "Read", "shell: reading files", "shell: other"):
            self.assertIn(name, s)
        self.assertAlmostEqual(s["prefix (system, tools, CLAUDE.md)"]["new_tokens"], PREFIX, delta=0.03 * PREFIX)

    def test_a_cold_gap_is_a_rewrite_of_what_was_there(self):
        m = self.d["main"]
        self.assertEqual(m["breaks"], {"gap > 60 min": 1})
        re = sum(s["rewrite_usd"] for s in m["sources"])
        self.assertGreater(re, 0.5)       # the whole context of call 30, at $8/M
        self.assertLess(re, 1.5)

    def new_tokens(self, rows):
        """{source: new tokens} the report gives for a log with these rows."""
        cfg = tempfile.mkdtemp(dir=self.tmp)
        os.makedirs(os.path.join(cfg, "projects", "p"))
        with open(os.path.join(cfg, "projects", "p", "s.jsonl"), "w", encoding="utf-8") as fh:
            fh.write("".join(json.dumps(dict(r, timestamp="2026-12-28T08:00:00.000Z")) + "\n" for r in rows))
        r = run_tool("sources.py", "--days", "0", "--json", cfg=cfg)
        self.assertEqual(r.returncode, 0, r.stderr)
        return {x["source"]: x["new_tokens"] for x in json.loads(r.stdout)["main"]["sources"]}

    def list_tokens(self, **row):
        """Tokens given to the deferred-tools list of a session with a single call."""
        att = {"type": "deferred_tools_delta", "addedNames": NAMES, "addedLines": NAMES}
        return self.new_tokens([dict({"type": "attachment", "attachment": att}, **row),
                                call("m", 90000)])["catalogue: deferred tools"]

    def test_a_list_counts_as_it_was_sent(self):
        """A mod can shorten the list: the attachment keeps every name, `rendered` has the text that went out."""
        text = "\n".join(NAMES)
        whole = self.list_tokens(rendered=[{"role": "user", "content": text}])
        short = self.list_tokens(rendered=[{"role": "user", "content": text[:len(text) // 4]}])
        grouped = self.list_tokens(rendered=[{"role": "user", "content": text}], textRewritten={"by": "prompt.attachment"})
        old = self.list_tokens()          # Claude Code before 2.1.289 kept no `rendered`
        self.assertAlmostEqual(short / whole, 0.25, delta=0.01)
        self.assertAlmostEqual(grouped / whole, 0.41 / 0.59, delta=0.01)
        self.assertAlmostEqual(old / whole, 1.0, delta=0.15)

    def test_what_toolsearch_loads_has_its_own_line(self):
        """Its result is a list of references; the definitions it put in the context are in `deferred_tools_record`."""
        entries = [{"name": "mcp__s__t%d" % i, "description": "d" * 900, "input_schema": {}} for i in range(20)]
        size = int(0.38 * len(json.dumps(entries)))
        t = self.new_tokens([
            call("m1", 60000, [{"type": "tool_use", "id": "t", "name": "ToolSearch", "input": {"query": "x"}}]),
            {"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "t", "content": [{"type": "tool_reference", "tool_name": "mcp__s__t1"}]}]}},
            {"type": "attachment", "attachment": {"type": "deferred_tools_record", "entries": entries}},
            call("m2", 60000 + 10 + 46 + size, read=60000)])
        self.assertAlmostEqual(t["loaded by ToolSearch"], size, delta=0.03 * size)

    def test_text_report_and_empty_dir(self):
        r = run_tool("sources.py", "--days", "0", cfg=self.cfg)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("catalogue: deferred tools", r.stdout)
        self.assertIn("R2", r.stdout)
        empty = os.path.join(self.tmp, "empty")
        os.makedirs(os.path.join(empty, "projects"), exist_ok=True)
        r = run_tool("sources.py", cfg=empty)
        self.assertEqual(r.returncode, 1)
        self.assertIn("no API calls", r.stderr)


if __name__ == "__main__":
    unittest.main()
