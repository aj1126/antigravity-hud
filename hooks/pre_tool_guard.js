#!/usr/bin/env node
/**
 * Antigravity Pre-Tool Safety Guardrail & Quota Monitor Hook
 * Intercepts destructive commands, cross-agent Claude CLI invocations (command-position
 * matcher with shell wrapper and interpreter inline-code inspection), nested double-quoted
 * pwsh -Command variable pre-expansion traps (Rule 119), guards live configuration files,
 * and monitors remaining quota thresholds locally.
 *
 * Accepted gap: variable indirection (e.g. `$c = 'claude'; & $c -p hi`) is not caught
 * by a static check.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const homeDir = process.env.USERPROFILE || process.env.HOME || os.homedir();
const geminiRoot = path.join(homeDir, '.gemini');

const HIGH_RISK_PATTERNS = [
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d\b/i,
  /\bgit\s+push\s+.*--force\b/i,
  /\bgit\s+push\s+.*-f\b/i,
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+/i,
  /\brmdir\s+\/s\s+\/q\s+/i,
  /\bRemove-Item\s+.*-Recurse\s+.*-Force\s+['"]?[A-Z]:\\?['"]?$/i,
  /\bdrop\s+database\b/i
];

// Cross-agent CLI dispatch patterns (segment-scoped, mutual manual-only policy)
const CLAUDE_EXE_BASENAME_RE = /^claude(?:[23])?(?:\.(?:exe|cmd|bat|ps1))?$/i;
const START_PROCESS_CLAUDE_RE = /^\s*(?:&\s*|\.\s*)?Start-Process\b[^\r\n;|&]*?(?:(?:['"\s\\/]|^)claude(?:[23])?(?:\.(?:exe|cmd|bat|ps1))?|@anthropic-ai[\\/]claude-code(?:[\\/]cli\.(?:js|mjs|cjs))?)(?=$|[\s'"&|;\r\n])/i;
const NPX_CLAUDE_RE = /@anthropic-ai[\\/]claude-code(?:@[^\s'"&|;)]+)?(?=$|[\s'"&|;)\r\n])/i;
const NODE_CLAUDE_CLI_RE = /@anthropic-ai[\\/]claude-code[\\/]cli\.(?:js|mjs|cjs)['"]?(?=$|[\s'"&|;)\r\n])/i;
const PROCESS_SPAWN_RE = /(?:\b(?:os\.system|os\.popen|Popen|child_process|execSync|execFileSync|spawn|spawnSync)\b|\bsubprocess\.)/;
const CLAUDE_TOKEN_RE = /\bclaude(?:[23])?(?:\.exe)?\b/i;

const CROSS_AGENT_CLI_PATTERNS = [
  CLAUDE_EXE_BASENAME_RE,
  START_PROCESS_CLAUDE_RE,
  NPX_CLAUDE_RE,
  NODE_CLAUDE_CLI_RE
];

const PWSH_DOUBLE_QUOTE_CMD_RE = /^\s*(?:&\s*|\.\s*)?(?:pwsh|powershell)(?:\.exe)?\s+([^;&|"]*?)-(?:c|Command)\s+"((?:`"|[^"])*)"/i;
const PWSH_UNESCAPED_VAR_RE = /(?<!`)\$[{_a-zA-Z?(]/;

/**
 * Splits a shell command string on unquoted separators (; && || | ( ) { } \r \n),
 * respecting single quotes (including PowerShell '' escapes), double quotes,
 * PowerShell backtick escapes (`" / ``), and backslash-escaped double quotes (\").
 */
function splitCommandSegments(cmd) {
  if (!cmd || typeof cmd !== 'string') return [];
  const segments = [];
  let cur = '';
  let quote = null;

  const flush = () => {
    const trimmed = cur.trim();
    if (trimmed) segments.push(trimmed);
    cur = '';
  };

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const next = i + 1 < cmd.length ? cmd[i + 1] : '';

    if (quote === "'") {
      cur += ch;
      if (ch === "'" && next === "'") {
        cur += next;
        i++;
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }

    if (quote === '"') {
      if ((ch === '`' && next) || (ch === '\\' && next === '"')) {
        cur += ch + next;
        i++;
        continue;
      }
      cur += ch;
      if (ch === '"') {
        quote = null;
      }
      continue;
    }

    // Outside quotes
    if (ch === '`' && next) {
      cur += ch + next;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      flush();
      i++;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '\r' || ch === '\n') {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return segments;
}

/**
 * Unquotes a single shell-quoted token or payload once.
 */
function unquoteOnce(str) {
  if (!str || typeof str !== 'string') return '';
  const s = str.trim();
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1).replace(/`"/g, '"').replace(/\\"/g, '"').replace(/``/g, '`');
  }
  return s;
}

/**
 * Tokenizes a segment's arguments into { raw, value, start, end } entries respecting quotes.
 */
function tokenizeArgs(str) {
  const tokens = [];
  let i = 0;
  const len = str.length;
  while (i < len) {
    while (i < len && /\s/.test(str[i])) i++;
    if (i >= len) break;
    const start = i;
    let quote = null;
    let raw = '';
    while (i < len) {
      const ch = str[i];
      const next = i + 1 < len ? str[i + 1] : '';
      if (quote === "'") {
        raw += ch;
        i++;
        if (ch === "'" && next === "'") {
          raw += next;
          i++;
        } else if (ch === "'") {
          quote = null;
        }
        continue;
      }
      if (quote === '"') {
        if ((ch === '`' && next) || (ch === '\\' && next === '"')) {
          raw += ch + next;
          i += 2;
          continue;
        }
        raw += ch;
        i++;
        if (ch === '"') {
          quote = null;
        }
        continue;
      }
      if (/\s/.test(ch)) break;
      if (ch === '`' && next) {
        raw += ch + next;
        i += 2;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        raw += ch;
        i++;
        continue;
      }
      raw += ch;
      i++;
    }
    tokens.push({ raw, value: unquoteOnce(raw), start, end: i });
  }
  return tokens;
}

/**
 * Extracts the leading executable (after optional PowerShell `&` or `.` call operator)
 * and remaining argument string from a single command segment.
 */
function extractLeadingCommand(segment) {
  let s = (segment || '').trim();
  while (/^(?:&|\.)\s+/.test(s)) {
    s = s.replace(/^(?:&|\.)\s+/, '').trim();
  }
  if (!s) return { rawExe: '', baseName: '', rest: '' };
  const tokens = tokenizeArgs(s);
  if (tokens.length === 0) return { rawExe: '', baseName: '', rest: '' };
  const first = tokens[0];
  const rawExe = first.value;
  const baseName = rawExe.split(/[\\/]/).pop() || '';
  const rest = s.slice(first.end).trim();
  return { rawExe, baseName, rest };
}

function evaluateSegmentCrossAgent(segment, depth = 0) {
  if (depth > 4 || !segment) return null;
  const { baseName, rest } = extractLeadingCommand(segment);
  if (!baseName) return null;

  // (a) Leading executable: block claude, claude2, claude3 (with optional ext/dir)
  if (CLAUDE_EXE_BASENAME_RE.test(baseName)) {
    return {
      safe: false,
      risk: 'CROSS_AGENT_CLI_BLOCKED',
      matched: 'leading-executable',
      message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${segment}"`
    };
  }

  const lowerBase = baseName.toLowerCase();

  // (b) Shell wrappers: cmd /c|/k, pwsh|powershell -c|-Command, bash|sh|wsl -c|-lc, iex|Invoke-Expression
  if (/^cmd(?:\.exe)?$/i.test(lowerBase)) {
    const tokens = tokenizeArgs(rest);
    const flagIdx = tokens.findIndex(t => /^\/[ck]$/i.test(t.value));
    if (flagIdx >= 0) {
      const tail = rest.slice(tokens[flagIdx].end).trim();
      const payload = unquoteOnce(tail);
      const inner = evaluateCrossAgentCli(payload, depth + 1);
      if (inner) return inner;
    }
  } else if (/^(?:pwsh|powershell)(?:\.exe)?$/i.test(lowerBase)) {
    const tokens = tokenizeArgs(rest);
    const flagIdx = tokens.findIndex(t => /^-(?:c|command)$/i.test(t.value));
    if (flagIdx >= 0) {
      const tail = rest.slice(tokens[flagIdx].end).trim();
      const payload = unquoteOnce(tail);
      const inner = evaluateCrossAgentCli(payload, depth + 1);
      if (inner) return inner;
    }
  } else if (/^(?:bash|sh|wsl)(?:\.exe)?$/i.test(lowerBase)) {
    const tokens = tokenizeArgs(rest);
    const flagIdx = tokens.findIndex(t => /^-(?:c|lc|cl)$/i.test(t.value));
    if (flagIdx >= 0 && flagIdx + 1 < tokens.length) {
      const payload = tokens[flagIdx + 1].value;
      const inner = evaluateCrossAgentCli(payload, depth + 1);
      if (inner) return inner;
    }
  } else if (/^(?:iex|invoke-expression)$/i.test(lowerBase)) {
    const cleaned = rest.replace(/^-Command\s+/i, '').trim();
    const payload = unquoteOnce(cleaned);
    const inner = evaluateCrossAgentCli(payload, depth + 1);
    if (inner) return inner;
  }

  // (c) Interpreter inline code: python|python3|py -c and node -e|--eval|-p
  if (/^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(lowerBase)) {
    const tokens = tokenizeArgs(rest);
    const flagIdx = tokens.findIndex(t => t.value === '-c');
    if (flagIdx >= 0 && flagIdx + 1 < tokens.length) {
      const payload = tokens[flagIdx + 1].value;
      if (PROCESS_SPAWN_RE.test(payload) && CLAUDE_TOKEN_RE.test(payload)) {
        return {
          safe: false,
          risk: 'CROSS_AGENT_CLI_BLOCKED',
          matched: 'interpreter-inline-python',
          message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${segment}"`
        };
      }
    }
  } else if (/^node(?:\.exe)?$/i.test(lowerBase)) {
    const tokens = tokenizeArgs(rest);
    const flagIdx = tokens.findIndex(t => /^(?:-e|--eval|-p|--print)$/i.test(t.value));
    if (flagIdx >= 0 && flagIdx + 1 < tokens.length) {
      const payload = tokens[flagIdx + 1].value;
      if (PROCESS_SPAWN_RE.test(payload) && CLAUDE_TOKEN_RE.test(payload)) {
        return {
          safe: false,
          risk: 'CROSS_AGENT_CLI_BLOCKED',
          matched: 'interpreter-inline-node',
          message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${segment}"`
        };
      }
    }
  }

  // (d) Keep existing patterns for Start-Process, npx ... @anthropic-ai/claude-code, node .../claude-code/cli.js
  if (/^start-process$/i.test(lowerBase) && START_PROCESS_CLAUDE_RE.test(segment)) {
    return {
      safe: false,
      risk: 'CROSS_AGENT_CLI_BLOCKED',
      matched: START_PROCESS_CLAUDE_RE.toString(),
      message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${segment}"`
    };
  }
  if (/^npx(?:\.(?:cmd|exe|ps1))?$/i.test(lowerBase) && NPX_CLAUDE_RE.test(rest)) {
    return {
      safe: false,
      risk: 'CROSS_AGENT_CLI_BLOCKED',
      matched: NPX_CLAUDE_RE.toString(),
      message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${segment}"`
    };
  }
  if (/^node(?:\.exe)?$/i.test(lowerBase) && NODE_CLAUDE_CLI_RE.test(rest)) {
    return {
      safe: false,
      risk: 'CROSS_AGENT_CLI_BLOCKED',
      matched: NODE_CLAUDE_CLI_RE.toString(),
      message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${segment}"`
    };
  }

  return null;
}

function evaluateCrossAgentCli(cmd, depth = 0) {
  if (depth > 4 || !cmd) return null;
  const segments = splitCommandSegments(cmd);
  for (const seg of segments) {
    const blocked = evaluateSegmentCrossAgent(seg, depth);
    if (blocked) return blocked;
  }
  return null;
}

/**
 * Segment-anchored Rule 119 guard: blocks nested double-quoted `pwsh -Command "..."`
 * containing unescaped PowerShell variables or `$(...)` subexpressions.
 */
function evaluatePwshDoubleQuoteVar(segment) {
  if (!segment || typeof segment !== 'string') return { safe: true };
  const match = PWSH_DOUBLE_QUOTE_CMD_RE.exec(segment);
  if (!match) return { safe: true };
  const payload = match[2];
  if (PWSH_UNESCAPED_VAR_RE.test(payload)) {
    return {
      safe: false,
      risk: 'RULE_119_PWSH_VAR_EXPANSION',
      matched: 'evaluatePwshDoubleQuoteVar',
      message: 'Blocked nested double-quoted pwsh -Command with unescaped PowerShell variable (Rule 119 pre-expansion trap). Write a scratch .ps1 file and run via pwsh -NoProfile -File, or use single quotes \'...\'.'
    };
  }
  return { safe: true };
}

function evaluateCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') {
    return { safe: true, warning: null };
  }

  // 1. Check for Destructive Commands
  for (const pattern of HIGH_RISK_PATTERNS) {
    if (pattern.test(cmd)) {
      return {
        safe: false,
        risk: 'HIGH_RISK_DESTRUCTIVE',
        matched: pattern.toString(),
        message: `Blocked potentially destructive command: "${cmd}"`
      };
    }
  }

  const segments = splitCommandSegments(cmd);

  // 1b. Block cross-agent Claude CLI invocations (mutual manual-only dispatch policy)
  for (const seg of segments) {
    const crossAgentBlocked = evaluateSegmentCrossAgent(seg, 0);
    if (crossAgentBlocked) {
      return {
        ...crossAgentBlocked,
        message: `Blocked cross-agent Claude CLI invocation (manual-only policy): "${cmd}"`
      };
    }
  }

  // 1c. Block nested double-quoted pwsh -Command with unescaped PowerShell variables (Rule 119)
  for (const seg of segments) {
    const r119Res = evaluatePwshDoubleQuoteVar(seg);
    if (!r119Res.safe) {
      return r119Res;
    }
  }

  // 2. Check Quota Thresholds (5h rolling and active weekly WTU / standard pool)
  const quotaFile = process.env.HUD_TEST_QUOTA_FILE || path.join(geminiRoot, 'tmp', 'last_quota.json');
  let quotaWarning = null;
  if (fs.existsSync(quotaFile)) {
    try {
      const quota = JSON.parse(fs.readFileSync(quotaFile, 'utf8'));
      const percent5h = quota.q5hPercent ?? quota.percent_remaining ?? quota.remaining_percentage;
      const percentWk = quota.qWkPercent ?? quota.qArgonWkPercent ?? quota.qGeminiWkPercent ?? quota.qFlashWkPercent;
      if (typeof percent5h === 'number' && percent5h < 15) {
        quotaWarning = `Quota Low (5h: ${percent5h}% remaining). Suggest reasoning effort adjustment (/effort low).`;
      } else if (typeof percentWk === 'number' && percentWk < 15) {
        quotaWarning = `Weekly Quota Low (Wk: ${percentWk}% remaining). Suggest reasoning effort adjustment (/effort low) or switching between Wk(A) and Wk(G) models.`;
      }
    } catch (_) {}
  }

  return { safe: true, warning: quotaWarning };
}

function expandTilde(p) {
  if (!p || typeof p !== 'string') return p;
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(homeDir, p.slice(1));
  }
  return p;
}

function evaluateTargetPath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return { safe: true };

  // Allow bypass during formal ratification protocols
  if (process.env.AGY_RATIFY_ACTIVE === '1') {
    return { safe: true };
  }

  const normalized = path.resolve(expandTilde(targetPath)).toLowerCase();
  const protectedPaths = [
    path.join(geminiRoot, 'config', 'rules').toLowerCase(),
    path.join(geminiRoot, 'antigravity-cli', 'mcp_config.json').toLowerCase(),
    path.join(geminiRoot, 'antigravity', 'mcp_config.json').toLowerCase(),
    path.join(geminiRoot, 'antigravity-ide', 'mcp_config.json').toLowerCase(),
    path.join(geminiRoot, 'config', 'mcp_config.json').toLowerCase(),
    path.join(geminiRoot, 'mcp_config.json').toLowerCase(),
    path.join(geminiRoot, 'GEMINI.md').toLowerCase()
  ];

  for (const p of protectedPaths) {
    if (normalized === p || normalized.startsWith(p + path.sep)) {
      return {
        safe: false,
        message: `Blocked direct write to live Antigravity configuration: "${targetPath}". Follow formal Learning Proposal ratification protocol (LP-vNN / agy-ratify).`
      };
    }
  }

  return { safe: true };
}

// Support stdin JSON and CLI execution
if (require.main === module) {
  const argvCommand = process.argv.slice(2).join(' ').trim();

  if (argvCommand) {
    const res = evaluateCommand(argvCommand);
    if (!res.safe) {
      console.error(`[SAFETY GUARD BLOCKED] ${res.message}`);
      process.exit(1);
    }
    if (res.warning) {
      console.warn(`[QUOTA ADVISORY] ${res.warning}`);
    }
    process.exit(0);
  }

  // Read stdin if piped
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { raw += d; });
  process.stdin.on('end', () => {
    if (!raw.trim()) process.exit(0);
    try {
      const data = JSON.parse(raw);
      const ti = data.toolCall?.args || data.tool_input || data.input || data;
      const cmd = ti?.command || ti?.CommandLine || ti?.cmd;
      const filesToCheck = ti ? [
        ti.path, ti.Path, ti.file_path,
        ti.destination, ti.dest, ti.target,
        ti.source, ti.src
      ].filter(f => f && typeof f === 'string') : [];

      if (cmd) {
        const cmdRes = evaluateCommand(cmd);
        if (!cmdRes.safe) {
          console.error(`[SAFETY GUARD BLOCKED] ${cmdRes.message}`);
          console.log(JSON.stringify({ decision: 'deny', reason: cmdRes.message }));
          process.exit(0);
        }
        if (cmdRes.warning) console.warn(`[QUOTA ADVISORY] ${cmdRes.warning}`);
      }

      for (const targetFile of filesToCheck) {
        const pathRes = evaluateTargetPath(targetFile);
        if (!pathRes.safe) {
          console.error(`[SAFETY GUARD BLOCKED] ${pathRes.message}`);
          console.log(JSON.stringify({ decision: 'deny', reason: pathRes.message }));
          process.exit(0);
        }
      }

      console.log(JSON.stringify({ decision: 'allow' }));
      process.exit(0);
    } catch (_) {
      console.log(JSON.stringify({ decision: 'allow' }));
      process.exit(0); // Fail-open on unparsable stream
    }
  });
}

module.exports = {
  evaluateCommand,
  evaluateTargetPath,
  splitCommandSegments,
  evaluatePwshDoubleQuoteVar,
  HIGH_RISK_PATTERNS,
  CROSS_AGENT_CLI_PATTERNS
};