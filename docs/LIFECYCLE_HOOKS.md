# 🛡️ Zero-Quota Antigravity Lifecycle Hooks Suite

The Antigravity HUD System includes a local, zero-cloud-token lifecycle hooks suite deployed to `~/.gemini/scripts/hooks/`.

---

## 📋 Hooks Inventory & Execution Lifecycle

| Hook Script | Trigger Event | Purpose | Exit Code |
| :--- | :--- | :--- | :--- |
| **`on_session_start.ps1`** | Executed on Antigravity session initialization | Performs pre-flight health validation, checks git status, and locates cognitive resume points (`.workspace_context/resume-points/`). | `0 (Success / Non-blocking)` |
| **`on_session_exit.ps1`** | Executed on Antigravity session exit or console closure | Spawns a detached background worker to generate session resume points, quad-syncs developer logs, auto-commits git changes, delivers Windows 11 Toast notifications, and writes permanent JSONL logs. | `0 (Success / Detached)` |
| **`pre_tool_guard.js`** | Executed prior to subshell tool execution | Zero-quota local command-position guardrail (`splitCommandSegments`) that blocks destructive shell commands (`git reset --hard`, `git push --force`, `rm -rf`), cross-agent `claude*` CLI invocations (leading executable, shell wrappers `cmd`/`pwsh`/`bash`/`sh`/`wsl`/`iex`, interpreter inline process-spawns in `python`/`node`, `Start-Process`, `npx @anthropic-ai/claude-code`, `node .../@anthropic-ai/claude-code/cli.js`), nested double-quoted `pwsh -Command` variable pre-expansion traps (Rule 119 via `evaluatePwshDoubleQuoteVar`), and unratified writes to protected `~/.gemini` paths (`evaluateTargetPath`) across both CLI argv and stdin JSON hook payloads (`{ decision: "allow" | "deny" }`), while allowing quoted search/read-only `.claude` references and warning on 5h/weekly (`Wk(A)`/`Wk(G)`) quota exhaustion (< 15%). | `0 (Safe or JSON decision emitted), 1 (Blocked via CLI argv)` |
| **`post_tool_format.js`** | Executed after file creation or modification tools | Automatically strips harmful UTF-8 BOM preambles and applies local Prettier formatting with zero LLM token cost. | `0 (Success), 1 (Format failure)` |

---

## 🔍 Detailed Hook Specifications

### 1. `hooks/on_session_start.ps1`
* **Execution Trigger:** Session launch.
* **Operations:**
  - Evaluates local HUD health via `node hud.js check`.
  - Determines Git branch and clean/dirty state without cloud calls.
  - Scans for latest cognitive resume point in `.workspace_context/resume-points/resume-point-latest.md`.
  - Prints clean one-line pre-flight banner to console.

### 2. `hooks/on_session_exit.ps1`
* **Execution Trigger:** Session exit, console closure, or `/exit` command.
* **Operations:**
  - Spawns detached background worker process via `pwsh -Detached`.
  - Generates timestamped resume point (`resume-point-YYYYMMDD_HHMMSS.md` and `resume-point-latest.md`).
  - Quad-syncs `DEVELOPER_LOG.md` across repository and global knowledge mirrors.
  - Commits and pushes changes to remote.
  - Delivers native Windows 11 toast notification with commit SHA.
  - Appends permanent execution log to `~/.gemini/logs/session_lifecycle.jsonl`.

### 3. `hooks/pre_tool_guard.js`
* **Execution Trigger:** Pre-tool invocation.
* **Operations:**
  - Supports both direct CLI argument checks (exit `0`/`1`) and PreToolUse stdin JSON hook payloads (`{ "decision": "allow" | "deny" }`).
  - Uses a quote- and backtick-aware command-position segmenter (`splitCommandSegments`) to block high-risk destructive commands (`git reset --hard`, `git push --force`, `rm -rf`, `drop database`) and cross-agent `claude*` CLI invocations across leading executables, shell wrappers (`cmd /c|/k`, `pwsh|powershell -c|-Command`, `bash|sh|wsl -c|-lc`, `iex|Invoke-Expression`), interpreter inline process-spawns (`python -c`, `node -e|--eval|-p`), `Start-Process`, `npx @anthropic-ai/claude-code`, and `node .../@anthropic-ai/claude-code/cli.js`, while allowing quoted search strings and non-executing `.claude` file reads (accepted static-check gap: variable indirection such as `$c = 'claude'; & $c -p hi`).
  - Blocks nested double-quoted `pwsh -Command "..."` invocations containing unescaped PowerShell variables or `$(...)` subexpressions (Rule 119 pre-expansion trap via `evaluatePwshDoubleQuoteVar`).
  - Protects live Antigravity rules, `mcp_config.json`, and `GEMINI.md` via `evaluateTargetPath` (bypassed only when `AGY_RATIFY_ACTIVE=1`).
  - Evaluates remaining 5-hour rolling and weekly (`Wk(A)` / `Wk(G)`) quotas from `~/.gemini/tmp/last_quota.json`.
  - Emits advisory warning when 5h or weekly quota drops below 15% (`Quota Low` / `Weekly Quota Low`).

### 4. `hooks/post_tool_format.js`
* **Execution Trigger:** Post-tool file write or modification.
* **Operations:**
  - Detects and strips harmful UTF-8 BOM preambles (`0xEF, 0xBB, 0xBF`).
  - Executes local non-interactive Prettier formatting on supported files (`.js`, `.ts`, `.json`, `.md`, `.html`, `.css`).
  - Zero token cost / 100% offline.
