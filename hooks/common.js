// Shared helpers for the hooks: read stdin JSON, measure the current context
// from the transcript tail, read/write the per-session peaks file.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const peaksPath = path.join(claudeDir, '.context-peaks.json');

// Context of the last real API call = input + cache_creation + cache_read: that
// is what the next call re-sends. Reads the tail of the transcript; some
// assistant lines carry a zeroed usage (synthetic), so keep walking back until
// a real call shows up. The tail grows if needed.
// Right after /compact the tail ends with a compact_boundary line and no call
// yet: the old usage would be the pre-compaction size, and postTokens is only
// the summary (measured 2-12x below the first real call), so report unknown.
// A "compact_boundary" quoted inside a tool_result comes escaped
// (\"compact_boundary\") and does not match.
function currentContext(transcriptPath) {
  const st = fs.statSync(transcriptPath);
  for (const len of [262144, 4194304].map(n => Math.min(n, st.size))) {
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].indexOf('"compact_boundary"') !== -1) return 0;
      if (lines[i].indexOf('"usage"') === -1) continue;
      let e;
      try { e = JSON.parse(lines[i]); } catch (_) { continue; }
      const u = e && e.message && e.message.usage;
      if (!u) continue;
      const ctx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      if (ctx > 0) return ctx;
    }
    if (len === st.size) break;
  }
  return 0;
}

// {} when the file is missing or empty; null when it exists but cannot be read
// or does not parse (another session mid-write, another process holding it
// open): callers must not write over it.
function readPeaks() {
  let raw;
  try { raw = fs.readFileSync(peaksPath, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? {} : null; }
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch (_) { return null; }
}

// Write to a temp file and rename it into place: sessions run in parallel and
// a reader must never see a half-written file. fsync before the rename: without it a
// crash keeps the new name and loses the data (21/12: 2.8 MB of NUL, hooks blind).
function writePeaks(peaks) {
  const tmp = peaksPath + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(peaks, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(tmp, peaksPath); } catch (e) { fs.unlinkSync(tmp); throw e; }
}

// The root the session started in. stdin `cwd` follows the Bash tool's persisted
// `cd` (the docs say so): 45 of 213 handoffs on one machine landed in a subfolder
// and 26 were never loaded. CLAUDE_PROJECT_DIR stays put.
function projectDir(data) {
  return process.env.CLAUDE_PROJECT_DIR || data.cwd || process.cwd();
}

// Exclusive lock around read -> modify -> write of the peaks file. Sessions that
// start in the same instant otherwise all read "not loaded" and the last rename
// wins (measured: 28 parallel starts delivered one handoff to 2-6 of them, and
// on Windows a rename over a file another process holds open fails with EPERM).
// The lock holds the owner's pid. It is stale, and removed, when that pid is gone
// (a hook killed at its 5 s timeout, install.py) or when it is older than 4 s:
// no live hook holds it that long, and 10 s made every other session wait 3 s
// and give up. process.kill(pid, 0): EPERM = alive (not ours), ESRCH = gone.
const lockPath = peaksPath + '.lock';
function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
// NaN: empty (mid-create) or old format; 0: gone or unreadable.
function holder() {
  try { return parseInt(fs.readFileSync(lockPath, 'utf8'), 10); } catch (_) { return 0; }
}
function lockPeaks(timeoutMs) {
  const until = Date.now() + (timeoutMs || 3000);
  for (;;) {
    try {
      fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
      return () => { try { fs.unlinkSync(lockPath); } catch (_) { /* already gone */ } };
    } catch (e) {
      // Windows answers EPERM, not EEXIST, for a lock another process is just deleting.
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(lockPath).mtimeMs; } catch (_) { /* released meanwhile */ }
      const pid = holder();
      // Read again after the check: a holder that released and exited in between
      // left the lock to another session, whose lock must not be removed.
      if (age > 4000 || (pid > 0 && !alive(pid) && holder() === pid)) { try { fs.unlinkSync(lockPath); } catch (_) { /* someone else did */ } continue; }
      if (Date.now() > until) throw new Error('peaks file locked by another session for ' + Math.round(age) + ' ms');
      sleep(5 + Math.floor(Math.random() * 15));
    }
  }
}

// Who a session belongs to across /clear; '' when unknown. Measured 15/10 on CLI 2.1.295: the
// SessionStart input carries no link to the cleared session. The desktop app starts a new CLI
// process on /clear (source "startup") but keeps its session id in CLAUDE_CODE_HOST_SESSION_ID;
// a terminal /clear keeps the process, and the CLI sets CLAUDE_PID for its hooks.
function lineage() {
  if (process.env.CLAUDE_CODE_HOST_SESSION_ID) return 'host:' + process.env.CLAUDE_CODE_HOST_SESSION_ID;
  return process.env.CLAUDE_PID ? 'pid:' + process.env.CLAUDE_PID : '';
}

function sessionId(data) {
  return data.session_id || path.basename(data.transcript_path, '.jsonl');
}

function k(n) { return Math.round(n / 1000) + 'k'; }

// Zelador: a mission the user armed for this desktop session (zelador/missao.py) and the watcher
// whose exit makes the keeper session send "segue" after a self-clear (zelador/vigia.py).
// null when this session has no armed mission; `watched` = a watcher process is alive.
const zDir = path.join(claudeDir, 'zelador');
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}
function mission() {
  const host = process.env.CLAUDE_CODE_HOST_SESSION_ID || '';
  if (!/^local_[\w-]+$/.test(host)) return null;
  const file = path.join(zDir, 'missoes', host + '.json');
  const m = readJson(file);
  if (!m || m.estado !== 'armada') return null;
  const v = readJson(path.join(zDir, 'vivo.json'));
  // The watcher wakes its keeper by exiting: with the keeper's CLI gone, nobody would be woken.
  return { host, file, m, watched: !!(v && v.pid > 0 && alive(v.pid) && !(v.cli > 0 && !alive(v.cli))) };
}
// This generation already filed its clear request: its handoff is written, the clear is queued.
function requested(z, sid) {
  const r = z && readJson(path.join(zDir, 'pedidos', z.host + '.json'));
  return !!r && r.sid === sid;
}

// A hook that dies with a stack trace (exit 1) is shown to the user on every
// prompt; one line on stderr and exit 0 keeps the failure visible in --debug
// without shouting or blocking.
function readStdin(cb) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => { raw += c; });
  process.stdin.on('end', () => {
    let data;
    try { data = JSON.parse(raw); } catch (_) { return; }
    try { cb(data); } catch (e) {
      process.stderr.write(path.basename(process.argv[1]) + ': ' + String(e.message || e).replace(/\s+/g, ' ') + '\n');
    }
  });
}

module.exports = { claudeDir, peaksPath, currentContext, readPeaks, writePeaks, lockPeaks, projectDir, sessionId, lineage, alive, k, readStdin, zDir, readJson, mission, requested };
