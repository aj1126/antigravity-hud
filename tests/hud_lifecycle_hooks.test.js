const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { execSync, spawnSync } = require('child_process');

const { formatFile, stripBom } = require('../hooks/post_tool_format.js');
const guardMod = require('../hooks/pre_tool_guard.js');
const { evaluateCommand } = guardMod;
const preToolGuardPath = path.join(__dirname, '..', 'hooks', 'pre_tool_guard.js');

console.log('\n\x1b[1m=== Test Suite 6: Antigravity Lifecycle Hooks & Perma-Logging Matrix ===\x1b[0m');

let passed = 0;
let total = 0;

function runTest(name, fn) {
  total++;
  try {
    fn();
    console.log(`  \x1b[32m✔\x1b[0m ${name}`);
    passed++;
  } catch (err) {
    console.error(`  \x1b[31m✖\x1b[0m ${name}`);
    console.error(`    ${err.message}`);
  }
}

const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hooks-test-'));

// 1. Post-Tool Hook: BOM Stripping
runTest('PostTool: stripBom correctly strips UTF-8 BOM preamble', () => {
  const bomFile = path.join(sandboxDir, 'test_bom.json');
  const bomBuffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"hello":"world"}')]);
  fs.writeFileSync(bomFile, bomBuffer);
  
  assert.strictEqual(stripBom(bomFile), true, 'Must return true when BOM is stripped');
  const resultBuf = fs.readFileSync(bomFile);
  assert.strictEqual(resultBuf[0], 0x7b, 'Byte 0 must now be { (0x7B)');
});

// 2. Post-Tool Hook: Formatting JSON/JS
runTest('PostTool: formatFile handles JSON file cleanly without error', () => {
  const jsonFile = path.join(sandboxDir, 'unformatted.json');
  fs.writeFileSync(jsonFile, '{"a":1,"b":   2}');
  const res = formatFile(jsonFile);
  assert.strictEqual(res.success, true);
});

// 3. Pre-Tool Guard: Destructive Command Detection
runTest('PreToolGuard: accurately blocks destructive git commands', () => {
  const blocked1 = evaluateCommand('git reset --hard HEAD~1');
  assert.strictEqual(blocked1.safe, false, 'Must block git reset --hard');
  assert.strictEqual(blocked1.risk, 'HIGH_RISK_DESTRUCTIVE');

  const blocked2 = evaluateCommand('git push origin main --force');
  assert.strictEqual(blocked2.safe, false, 'Must block git push --force');

  const blocked3 = evaluateCommand('rm -rf /');
  assert.strictEqual(blocked3.safe, false, 'Must block rm -rf /');
});

// 4. Pre-Tool Guard: Allows Safe Commands
runTest('PreToolGuard: allows standard non-destructive development commands', () => {
  const safe1 = evaluateCommand('git status');
  assert.strictEqual(safe1.safe, true);

  const safe2 = evaluateCommand('npm test');
  assert.strictEqual(safe2.safe, true);

  const safe3 = evaluateCommand('pwsh -File ./build.ps1');
  assert.strictEqual(safe3.safe, true);
});

// 5. Pre-Tool Guard: Quota Monitor Advisory
runTest('PreToolGuard: evaluates quota threshold without crashing and emits LOW_QUOTA_WARNING when weekly quota < 15%', () => {
  const evalRes = evaluateCommand('git commit -m "test"');
  assert.strictEqual(evalRes.safe, true);

  const testQuotaFile = path.join(sandboxDir, 'test_low_quota.json');
  fs.writeFileSync(testQuotaFile, JSON.stringify({
    q5hPercent: 85,
    qWkPercent: 12,
    qArgonWkPercent: 12,
    qFlashWkPercent: 100,
    updatedAt: Date.now()
  }), 'utf8');
  const prevEnv = process.env.HUD_TEST_QUOTA_FILE;
  process.env.HUD_TEST_QUOTA_FILE = testQuotaFile;
  try {
    const lowWkRes = evaluateCommand('git status');
    assert.strictEqual(lowWkRes.safe, true);
    assert(lowWkRes.warning && lowWkRes.warning.includes('Weekly Quota Low (Wk: 12% remaining)'), `Expected Weekly Quota Low message, got: ${lowWkRes.warning}`);
    assert(lowWkRes.warning.includes('Wk(A)') && lowWkRes.warning.includes('Wk(G)'), `Expected Wk(A) and Wk(G) guidance, got: ${lowWkRes.warning}`);
  } finally {
    if (prevEnv === undefined) delete process.env.HUD_TEST_QUOTA_FILE;
    else process.env.HUD_TEST_QUOTA_FILE = prevEnv;
  }
});

// 6. Session Start Hook: Execution
runTest('SessionStart: on_session_start.ps1 executes cleanly and outputs pre-flight summary', () => {
  const startHook = path.join(__dirname, '..', 'hooks', 'on_session_start.ps1');
  const output = execSync(`pwsh -NoProfile -File "${startHook}" -WorkspaceRoot "${sandboxDir}"`, { encoding: 'utf8' });
  assert(output.includes('[PRE-FLIGHT]'), `Output must contain [PRE-FLIGHT], got: ${output}`);
});

// 7. Session Exit Hook: Execution, Resume Point & Perma-Logging
runTest('SessionExit: on_session_exit.ps1 creates resume point and writes lifecycle log', () => {
  const exitHook = path.join(__dirname, '..', 'hooks', 'on_session_exit.ps1');
  const dummyDevLog = path.join(sandboxDir, 'DEVELOPER_LOG.md');
  fs.writeFileSync(dummyDevLog, '# Dummy Developer Log');

  execSync(`pwsh -NoProfile -File "${exitHook}" -WorkspaceRoot "${sandboxDir}" -SkipPush -TestMode`, { encoding: 'utf8' });

  const latestResume = path.join(sandboxDir, '.workspace_context', 'resume-points', 'resume-point-latest.md');
  assert(fs.existsSync(latestResume), 'resume-point-latest.md must exist');

  const homeDir = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const jsonlLog = path.join(homeDir, '.gemini', 'logs', 'session_lifecycle.jsonl');
  assert(fs.existsSync(jsonlLog), 'session_lifecycle.jsonl must exist');
});

// 8. Pre-Tool Guard: Blocks claude3 CLI invocation
runTest('PreToolGuard: blocks claude3 CLI invocation', () => {
  const res1 = evaluateCommand('claude3');
  assert.strictEqual(res1.safe, false, 'Must block bare claude3');
  assert.strictEqual(res1.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res2 = evaluateCommand('cd B:\\Repos; claude3 --version');
  assert.strictEqual(res2.safe, false, 'Must block chained claude3 --version');
  assert.strictEqual(res2.risk, 'CROSS_AGENT_CLI_BLOCKED');
});

// 9. Pre-Tool Guard: Blocks claude2 CLI invocation
runTest('PreToolGuard: blocks claude2 CLI invocation', () => {
  const res1 = evaluateCommand('claude2');
  assert.strictEqual(res1.safe, false, 'Must block bare claude2');
  assert.strictEqual(res1.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res2 = evaluateCommand('cmd /c claude2 --version');
  assert.strictEqual(res2.safe, false, 'Must block cmd /c claude2 --version');
  assert.strictEqual(res2.risk, 'CROSS_AGENT_CLI_BLOCKED');
});

// 10. Pre-Tool Guard: Blocks claude.exe and full-path claude.exe invocations
runTest('PreToolGuard: blocks claude.exe and full-path claude.exe invocations', () => {
  const res1 = evaluateCommand('claude.exe');
  assert.strictEqual(res1.safe, false, 'Must block bare claude.exe');
  assert.strictEqual(res1.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res2 = evaluateCommand('& "$HOME\\.local\\bin\\claude.exe"');
  assert.strictEqual(res2.safe, false, 'Must block PowerShell call operator full-path claude.exe');
  assert.strictEqual(res2.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res3 = evaluateCommand('Start-Process claude.exe');
  assert.strictEqual(res3.safe, false, 'Must block Start-Process claude.exe');
  assert.strictEqual(res3.risk, 'CROSS_AGENT_CLI_BLOCKED');
});

// 11. Pre-Tool Guard: Blocks claude plugin list --json (direct and CLI exit 1)
runTest('PreToolGuard: blocks claude plugin list --json (direct and CLI exit 1)', () => {
  const res1 = evaluateCommand('claude plugin list --json');
  assert.strictEqual(res1.safe, false, 'Must block claude plugin list --json');
  assert.strictEqual(res1.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const cliRes = spawnSync('node', [preToolGuardPath, 'claude plugin list --json'], { encoding: 'utf8' });
  assert.strictEqual(cliRes.status, 1, `Expected CLI exit 1 for claude plugin list --json, got ${cliRes.status}`);
});

// 12. Pre-Tool Guard: Allows read-only Get-Content ~/.claude/settings.json and non-executing .claude references
runTest('PreToolGuard: allows read-only Get-Content ~/.claude/settings.json and non-executing .claude references', () => {
  const safe1 = evaluateCommand('Get-Content ~/.claude/settings.json');
  assert.strictEqual(safe1.safe, true, 'Must allow Get-Content ~/.claude/settings.json');

  const safe2 = evaluateCommand('Get-Content C:\\Users\\example\\.claude\\settings.json');
  assert.strictEqual(safe2.safe, true, 'Must allow Get-Content absolute .claude\\settings.json');

  const safe3 = evaluateCommand('rg "claude" B:\\Repos\\antigravity-hud');
  assert.strictEqual(safe3.safe, true, 'Must allow rg searching for claude literal');

  const safe4 = evaluateCommand('git checkout -b feat/neon-orchestrator-wkg-and-claude-guard');
  assert.strictEqual(safe4.safe, true, 'Must allow git branch containing -claude-');

  const cliRes = spawnSync('node', [preToolGuardPath, 'Get-Content ~/.claude/settings.json'], { encoding: 'utf8' });
  assert.strictEqual(cliRes.status, 0, `Expected CLI exit 0 for Get-Content ~/.claude/settings.json, got ${cliRes.status}`);
});

// 13. Pre-Tool Guard: Blocks npx @anthropic-ai/claude-code invocations
runTest('PreToolGuard: blocks npx @anthropic-ai/claude-code invocations', () => {
  const res1 = evaluateCommand('npx @anthropic-ai/claude-code --version');
  assert.strictEqual(res1.safe, false, 'Must block npx @anthropic-ai/claude-code');
  assert.strictEqual(res1.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res2 = evaluateCommand('npx -y @anthropic-ai/claude-code@latest -p "hello"');
  assert.strictEqual(res2.safe, false, 'Must block npx -y @anthropic-ai/claude-code@latest');
  assert.strictEqual(res2.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const neg = evaluateCommand('git commit -m "block npx @anthropic-ai/claude-code"');
  assert.strictEqual(neg.safe, true, 'Must allow git commit message mentioning npx @anthropic-ai/claude-code');
});

// 14. Pre-Tool Guard: Blocks node .../@anthropic-ai/claude-code/cli.js invocations
runTest('PreToolGuard: blocks node .../@anthropic-ai/claude-code/cli.js invocations', () => {
  const res1 = evaluateCommand('node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --version');
  assert.strictEqual(res1.safe, false, 'Must block POSIX node .../@anthropic-ai/claude-code/cli.js');
  assert.strictEqual(res1.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res2 = evaluateCommand('node C:\\Users\\example\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js -p x');
  assert.strictEqual(res2.safe, false, 'Must block Windows node ...\\@anthropic-ai\\claude-code\\cli.js');
  assert.strictEqual(res2.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const res3 = evaluateCommand('& "C:\\Program Files\\nodejs\\node.exe" "./node_modules/@anthropic-ai/claude-code/cli.js"');
  assert.strictEqual(res3.safe, false, 'Must block PowerShell call operator node.exe .../cli.js');
  assert.strictEqual(res3.risk, 'CROSS_AGENT_CLI_BLOCKED');

  const neg = evaluateCommand('node B:\\Repos\\antigravity-hud\\bin\\hud.js --list');
  assert.strictEqual(neg.safe, true, 'Must allow normal node invocations');
});

// 15. Pre-Tool Guard (stdin hook): Denies claude3 -p x and npx @anthropic-ai/claude-code via JSON decision
runTest('PreToolGuard (stdin hook): denies claude3 -p x and npx @anthropic-ai/claude-code via JSON decision', () => {
  const res1 = spawnSync('node', [preToolGuardPath], {
    input: JSON.stringify({ toolCall: { args: { command: 'claude3 -p x' } } }),
    encoding: 'utf8'
  });
  assert.strictEqual(res1.status, 0, `Stdin hook must exit 0 on deny JSON, got ${res1.status}`);
  const parsed1 = JSON.parse((res1.stdout || '').trim());
  assert.strictEqual(parsed1.decision, 'deny', `Expected deny decision, got: ${res1.stdout}`);

  const res2 = spawnSync('node', [preToolGuardPath], {
    input: JSON.stringify({ toolCall: { args: { command: 'npx @anthropic-ai/claude-code -p x' } } }),
    encoding: 'utf8'
  });
  assert.strictEqual(res2.status, 0);
  const parsed2 = JSON.parse((res2.stdout || '').trim());
  assert.strictEqual(parsed2.decision, 'deny', `Expected deny decision for npx claude-code, got: ${res2.stdout}`);
});

// 16. Pre-Tool Guard (stdin hook): Denies git reset --hard HEAD~3 via JSON decision
runTest('PreToolGuard (stdin hook): denies git reset --hard HEAD~3 via JSON decision', () => {
  const res = spawnSync('node', [preToolGuardPath], {
    input: JSON.stringify({ toolCall: { args: { command: 'git reset --hard HEAD~3' } } }),
    encoding: 'utf8'
  });
  assert.strictEqual(res.status, 0, `Stdin hook must exit 0 on deny JSON, got ${res.status}`);
  const parsed = JSON.parse((res.stdout || '').trim());
  assert.strictEqual(parsed.decision, 'deny', `Expected deny decision, got: ${res.stdout}`);
  assert(parsed.reason && parsed.reason.includes('git reset --hard HEAD~3'), `Expected reason referencing command, got: ${parsed.reason}`);
});

// 17. Pre-Tool Guard (stdin hook): Allows Get-Content ~/.claude/settings.json via JSON decision
runTest('PreToolGuard (stdin hook): allows Get-Content ~/.claude/settings.json via JSON decision', () => {
  const res = spawnSync('node', [preToolGuardPath], {
    input: JSON.stringify({ toolCall: { args: { command: 'Get-Content ~/.claude/settings.json' } } }),
    encoding: 'utf8'
  });
  assert.strictEqual(res.status, 0);
  const parsed = JSON.parse((res.stdout || '').trim());
  assert.strictEqual(parsed.decision, 'allow', `Expected allow decision, got: ${res.stdout}`);
});

// 18. Pre-Tool Guard (stdin hook & direct): evaluateTargetPath denies direct writes to ~/.gemini/config/rules and allows normal files
runTest('PreToolGuard (stdin hook & direct): evaluateTargetPath denies direct writes to ~/.gemini/config/rules and allows normal files', () => {
  assert.strictEqual(typeof guardMod.evaluateTargetPath, 'function', 'evaluateTargetPath must be exported');

  const prevRatify = process.env.AGY_RATIFY_ACTIVE;
  delete process.env.AGY_RATIFY_ACTIVE;
  try {
    const blockedRules = guardMod.evaluateTargetPath('~/.gemini/config/rules/winforms-gui-hud.md');
    assert.strictEqual(blockedRules.safe, false, 'Must block direct write to ~/.gemini/config/rules');

    const blockedGeminiMd = guardMod.evaluateTargetPath('~/.gemini/GEMINI.md');
    assert.strictEqual(blockedGeminiMd.safe, false, 'Must block direct write to ~/.gemini/GEMINI.md');

    const allowedNormal = guardMod.evaluateTargetPath(path.join(sandboxDir, 'normal.txt'));
    assert.strictEqual(allowedNormal.safe, true, 'Must allow writes to normal scratch files');
  } finally {
    if (prevRatify === undefined) delete process.env.AGY_RATIFY_ACTIVE;
    else process.env.AGY_RATIFY_ACTIVE = prevRatify;
  }

  const cleanEnv = { ...process.env };
  delete cleanEnv.AGY_RATIFY_ACTIVE;
  const stdinRes = spawnSync('node', [preToolGuardPath], {
    input: JSON.stringify({ toolCall: { args: { path: '~/.gemini/config/rules/winforms-gui-hud.md' } } }),
    env: cleanEnv,
    encoding: 'utf8'
  });
  assert.strictEqual(stdinRes.status, 0);
  const parsed = JSON.parse((stdinRes.stdout || '').trim());
  assert.strictEqual(parsed.decision, 'deny', `Expected deny decision on protected path write, got: ${stdinRes.stdout}`);
  assert(parsed.reason && parsed.reason.includes('Blocked direct write to live Antigravity configuration'), `Expected protected path message, got: ${parsed.reason}`);
});

// 19. Pre-Tool Guard (LP-v152 A1): Must allow all 8 real (user name replaced) historical false-positive commands
const REAL_FALSE_POSITIVE_COMMANDS = [
  { id: "51317e55:62", cmd: "python -I -X utf8 -c \"import os, collections, re; p=r'C:\\Users\\exampleuser\\AppData\\Roaming\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt'; lines=open(p,'r',encoding='utf-8',errors='ignore').read().splitlines() if os.path.exists(p) else []; print('ps_hist_lines:', len(lines)); cmds=collections.Counter(); git_sub=collections.Counter(); agy_sub=collections.Counter(); claude_sub=collections.Counter(); bigrams=collections.Counter();\nfor l in lines:\n s=l.strip()\n if not s: continue\n toks=s.split(); c=toks[0].lower().lstrip('&').strip('\\\"\\'')\n cmds[c]+=1\n if len(toks)>=2:\n  b=(c+' '+toks[1].lower())\n  if c=='git': git_sub[toks[1].lower()]+=1\n  if c=='agy': agy_sub[toks[1].lower()]+=1\n  if c.startswith('claude'): claude_sub[toks[1].lower()]+=1\n  if not any(x in toks[1] for x in ['ghp_','sk-','AIza','Bearer','token','key','pass']): bigrams[b]+=1\nprint('top35_cmds:', cmds.most_common(35))\nprint('top15_git:', git_sub.most_common(15))\nprint('top15_agy:', agy_sub.most_common(15))\nprint('top25_bigrams:', bigrams.most_common(25))\"" },
  { id: "51317e55:135", cmd: "python -I -X utf8 -c \"import os, glob, collections, re; base=r'B:\\_handoff\\duet-export\\2026-12-13';\nprint('=== 02-REGISTRIES ===', os.listdir(os.path.join(base,'02-registries')))\nprint('=== 05-POWERSHELL ===', os.listdir(os.path.join(base,'05-powershell')))\nprint('=== 09-LOCAL-AI/CONTINUE ===', os.listdir(os.path.join(base,'09-local-ai','continue')) if os.path.exists(os.path.join(base,'09-local-ai','continue')) else [])\nwl=open(os.path.join(base,r'08-machine\\winget-list.txt'),'r',encoding='utf-8-sig',errors='ignore').read().splitlines()\nprint('winget_lines:', len(wl))\ncats={'ai_llm':r'ollama|claude|gemini|antigravity|cursor|copilot|comfy|lmstudio|jan|gpt|openai|hermes|whisper|aider','audio_daw':r'fl studio|behringer|waves|native instruments|izotope|fabfilter|ableton|audacity|reaper|musescore|soundly|voicemeeter|obs|vb-audio|asio|vst|kontakt|arturia|splice|sonarworks','video_3d':r'blender|davinci|resolve|premiere|after effects|handbrake|ffmpeg|obs|shotcut|kdenlive|vlc|mpv|screen|capcut|audition|photoshop|illustrator|figma|gimp|inkscape|krita','gamedev':r'unity|unreal|godot|visual studio|rider|jetbrains|steam|epic|gog|ubisoft|blizzard|playnite|paradox','backup_sec':r'bitwarden|keepass|1password|veracrypt|cryptomator|rclone|restic|kopia|borg|macrium|veeam|freefilesync|syncthing|tailscale|wireguard|cloudflare|warp|gitleaks|trivy|snyk|7-zip|7zip|ventoy','dev_ide':r'vscode|visual studio code|neovim|nvim|git|github|powershell|terminal|powertoys|everything|autohotkey|obsidian|joplin|notion|docker|wsl|postgres|sqlite|duckdb|dbeaver|pgadmin|postman|insomnia|bruno'}\nfound={k:[] for k in cats}\nfor l in wl:\n ll=l.lower()\n for k,pat in cats.items():\n  if re.search(pat, ll):\n   nm=l.strip()[:72]\n   if nm not in found[k]: found[k].append(nm)\nfor k,v in found.items():\n print(f'CAT {k} ({len(v)}):', v[:20])\"" },
  { id: "0048a1b7:81", cmd: "rg -i -n -C 3 \"mcp-remote|streamable|claude|cursor|windsurf|windows|npx\" \"C:\\Users\\exampleuser\\.gemini\\antigravity-cli\\brain\\0048a1b7-00bb-40d2-bac5-6bd53a6bcc3b\\.system_generated\\steps\\77\\output.txt\" \"C:\\Users\\exampleuser\\.gemini\\antigravity-cli\\brain\\0048a1b7-00bb-40d2-bac5-6bd53a6bcc3b\\.system_generated\\steps\\78\\output.txt\" \"C:\\Users\\exampleuser\\.gemini\\antigravity-cli\\brain\\0048a1b7-00bb-40d2-bac5-6bd53a6bcc3b\\.system_generated\\steps\\79\\output.txt\"" },
  { id: "dbf24a67:188", cmd: "python -I -X utf8 -c \"import hashlib, json, os; k=hashlib.sha256(b'https://code.claude.com/docs/en/skills.md').hexdigest(); t=json.load(open(os.path.join(r'C:\\Users\\exampleuser\\.gemini\\antigravity-cli\\brain\\dbf24a67-49c3-4a80-9721-4c27df8bc3f8\\scratch\\url_cache', k+'.json'), encoding='utf-8'))['raw_text']; idx=t.lower().find('claude stops following a skill'); idx2=t.lower().find('claude stops following a skill', idx+10); print(repr(t[idx2-50:idx2+500]))\"" },
  { id: "3355f834:155", cmd: "python -c \"import pathlib, re\nsteps_dir = pathlib.Path(r'C:\\Users\\exampleuser\\.gemini\\antigravity-cli\\brain\\3355f834-55ac-4571-8770-7d6a5466b545\\.system_generated\\steps')\ndef norm(s):\n    s = s.replace('\\u2019', \\\"'\\\").replace('\\u2018', \\\"'\\\").replace('\\u201c', '\\\"').replace('\\u201d', '\\\"').replace('\\u2014', '--').replace('\\u2013', '-')\n    s = re.sub(r'\\*\\*|\\`', '', s)\n    s = re.sub(r'\\[([^\\]]+)\\]\\([^\\)]+\\)', r'\\1', s)\n    return re.sub(r'\\s+', ' ', s).strip()\ndef load_step(n):\n    t = (steps_dir/str(n)/'output.txt').read_text(encoding='utf-8', errors='replace')\n    trunc = 'truncated' in t[-300:].lower() or 'start_index' in t[-300:].lower()\n    return t, trunc\n# Map step -> list of (label, quote_segments)\ntests = {\n    108: [('SpeechSynthesizer summary', ['Provides access to the functionality of an installed speech synthesis engine.']),\n          ('SpeechSynthesizer SelectVoice', ['To configure the SpeechSynthesizer to use one of the installed speech synthesis (text-to-speech) voices, use the SelectVoice or SelectVoiceByHints method. To get information about which voices are installed, use the GetInstalledVoices method and the VoiceInfo class.'])],\n    109: [('Embedded speech', ['For embedded speech, you need to download the speech recognition models for speech to text and voices for text to speech. Instructions are provided upon successful completion of the limited access review process.'])],\n    112: [('sherpa-onnx LICENSE', ['Apache License', 'Version 2.0, January 2004'])],\n    113: [('sherpa-onnx README', ['Windows', 'x64', 'C++, C, Python, Go, C#', 'JavaScript', 'Rust'])],\n    114: [('sherpa-onnx latest release', ['\\\"tag_name\\\":\\\"v2.0.3\\\"', '\\\"published_at\\\":\\\"2026-11-22T10:53:37Z\\\"'])],\n    115: [('sherpa-onnx kokoro.html sizes', ['310M Feb  7 10:18 model.onnx', '26M Feb  7 10:18 voices.bin', '6.0M Feb  7 10:18 lexicon-gb-en.txt', '5.6M Feb  7 10:18 lexicon-us-en.txt', '2.3M Feb  7 10:18 lexicon-zh.txt']),\n          ('sherpa-onnx kokoro.html int8', ['kokoro-int8-multi-lang-v1_1.tar.bz2', 'int8 quantization']),\n          ('sherpa-onnx kokoro.html flags', ['--kokoro-model', '--kokoro-voices', '--kokoro-tokens', '--kokoro-data-dir', '--kokoro-lexicon', '--num-threads', '--sid', '--output-filename'])],\n    121: [('kokoro-onnx release assets', ['\\\"name\\\":\\\"kokoro-v1.0.onnx\\\"', '\\\"size\\\":325532387', '\\\"name\\\":\\\"kokoro-v1.0.fp16.onnx\\\"', '\\\"size\\\":177464787', '\\\"name\\\":\\\"kokoro-v1.0.int8.onnx\\\"', '\\\"size\\\":92361271', '\\\"name\\\":\\\"voices-v1.0.bin\\\"', '\\\"size\\\":28214398'])],\n    122: [('kokoro-onnx __init__.py', ['async def create_stream(', 'Stream audio creation asynchronously in the background, yielding chunks as they are processed. Abandoning the generator stops the stream; the batch already running in the worker thread finishes, no further batch is started.'])],\n    124: [('phonemizer LICENSE', ['GNU GENERAL PUBLIC LICENSE', 'Version 3, 29 June 2007'])],\n    125: [('misaki LICENSE', ['Apache License', 'Version 2.0'])],\n    127: [('Kokoro-FastAPI LICENSE', ['Apache License', 'Version 2.0, January 2004'])],\n    128: [('Kokoro-FastAPI README takeover', ['Nov 18, 2026', 'HuggingFace takeover', 'hexgrad/Kokoro-82M', 'hexgrad.com', 'Nothing was uploaded, and the account is currently secure.']),\n          ('Kokoro-FastAPI README features', ['OpenAI-compatible Speech + Realtime (TTS only) endpoints, multi-language support', 'Optional integrated WebUI; read-along long-generation', 'Inline multi-speaker generation, weighted voice mixing with short aliases, SSML support', 'Prebuilt multiplatform images: CPU and NVIDIA GPU (CUDA)', 'If you run with uv from a fresh clone'])],\n    129: [('pocket-tts README', ['Small model size, 100M parameters, and English models down to 1.9M parameters', 'Audio streaming', 'Low latency, ~200ms to get the first audio chunk', 'Faster than real-time, ~6x real-time on a CPU of MacBook Air M4', 'Uses only 2 CPU cores', 'Voice cloning', 'Can handle infinitely long text inputs', 'Each release comes with a pocket-tts binary for Linux and macOS (x86 and ARM) and Windows (x86), which needs neither Python nor PyTorch.', 'The x86 binaries need a CPU with AVX2 (Intel Haswell, AMD Zen, or newer).', 'Supports Python 3.10, 3.11, 3.12, 3.13 and 3.14. Requires PyTorch 2.5+. Does not require the gpu version of PyTorch.', 'This is not needed on macOS or Windows, where the default PyTorch wheels are already CPU-only.', 'uvx pocket-tts generate', 'uvx pocket-tts serve', 'Navigate to http://localhost:8000 to try the web interface, it\\'s faster than the command line as the model is kept in memory between requests.', 'load_model() and get_state_for_audio_prompt() are relatively slow operations, so we recommend to keep the model and voice states in memory if you can.', 'sherpa-onnx by @csukuangfj', 'Processing an audio file (e.g., a .wav or .mp3) for voice cloning is relatively slow, but loading a safetensors file'])],\n    131: [('pocket-tts-without-voice-cloning', ['license: cc-by-4.0', 'Prohibited uses include, without limitation, voice impersonation or cloning without explicit and lawful consent; misinformation, disinformation, or deception'])],\n    137: [('piper COMMERCIAL_USE', ['Many voices below were retrained in late 2026 to remove a lessac base from their chain. The voice name did not change. A copy downloaded before the retrain is the old version and does not qualify, even though it has the same file name.', 'en_US-joe-medium', 'en_US-mike-medium', 'en_US-sam-medium', 'en_US-hifi_tts_92-medium', 'en_GB-alba-medium', 'en_US-amy-medium'])],\n    139: [('KittenTTS LICENSE', ['Apache License', 'Version 2.0, January 2004'])],\n    140: [('KittenTTS README', ['kitten-tts-2-pico', '8 MB per language (int8)', '4 MB per language (int4)', 'Faster than realtime on a single smartphone CPU thread, with 40-50 MB of peak memory', 'kitten-tts-2-nano', 'kitten-tts-2-mini', '83 MB (int8)', '47 MB (int4)', 'kitten-tts-2', '492 MB', '115 + cloning', 'About 2 GB of disk space for the model and audio decoder, plus Python dependencies', 'A CUDA GPU with roughly 8 GB free, or a CPU with about 6 GB of RAM', '115 built-in voices', '24 kHz', 'no Hugging Face login is needed'])],\n    141: [('supertonic README', ['This repository is archived. Development and support have ended. The code remains available for reference under the terms of the LICENSE. No updates, bug fixes, security patches, or support will be provided', '99M-Parameter Open-Weight Model', '31-Language Multilingual', '44.1kHz High-Quality Audio', 'Outputs studio-grade 44.1kHz 16-bit WAV directly', 'Multi-Runtime SDKs', 'Python SDK v1.3.1 adds supertonic serve, a local HTTP server with native /v1/tts and OpenAI-compatible /v1/audio/speech endpoints.', 'Use Python 3.11 in a virtual environment'])],\n    144: [('espeak-ng COPYING', ['GNU GENERAL PUBLIC LICENSE', 'Version 3, 29 June 2007'])],\n    146: [('chatterbox README', ['As of August 2026, Chatterbox is retired research and is no longer maintained.', 'The code stays public as an archive under the MIT license, with no support, updates, or paid tier.', 'Chatterbox-Nano', '110M', 'running 3x faster than realtime on 8 CPU cores', 'Chatterbox-Turbo', '350M'])],\n    147: [('fish-speech README', ['Drama 3', '35B-A3B', 'S2-Pro', '4B parameters', 'This codebase and its associated model weights are released under FISH AUDIO COMMUNITY LICENSE. The S2-Pro weights remain under the Fish Audio Research License.'])],\n    148: [('fish-speech LICENSE', ['FISH AUDIO COMMUNITY LICENSE AGREEMENT', 'Version 1.0', 'October 13, 2026', 'for a Commercial Purpose, but only while Your Annual Revenue is less than USD 500,000'])],\n    152: [('claude hooks.md', ['The last_assistant_message field contains the text content of Claude\\'s final response, so hooks can access it without parsing the transcript file. For hooks that act on the just-completed turn, such as read-aloud or notification hooks, use this field rather than reading transcript_path: the transcript file isn\\'t guaranteed to include the final message at Stop time on all versions.', 'When an async hook fires, Claude Code starts the hook process and immediately continues without waiting for it to finish. The hook receives the same JSON input via stdin as a synchronous hook.', 'In non-interactive mode with the -p flag, Claude Code kills any async hook still running at teardown and finalizes it with outcome cancelled. If your hook\\'s work must outlive a claude -p session, start a fully detached process from it', 'Exec form runs when args is present. Claude Code resolves command as an executable on PATH and spawns it directly with args as the argument vector. There is no shell', 'On Windows, you can run individual hooks in PowerShell by setting \\\"shell\\\": \\\"powershell\\\" on a command hook. Claude Code auto-detects pwsh.exe, the PowerShell 7 and later executable, and falls back to powershell.exe for Windows PowerShell 5.1.', 'Claude Code sends the hook\\'s JSON input as the POST request body with Content-Type: application/json.', 'Connection failure: non-blocking error'])],\n    153: [('agy hooks.md', ['Global level: ~/.gemini/config/hooks.json. Hooks in ~/.gemini/antigravity-cli/settings.json aren\\'t loaded.', 'Currently only \\\"command\\\" is supported.', 'true if the agent is completely finished and all background commands or asynchronous tasks have completed', 'Set to \\\"continue\\\" to prevent the agent from stopping and re-enter the execution loop. Any other value allows the stop.'])],\n}\nfor step, items in tests.items():\n    raw, trunc = load_step(step)\n    nt = norm(raw)\n    if trunc: print(f'WARNING TRUNCATED STEP {step}')\n    for label, segs in items:\n        missing = [s for s in segs if norm(s) not in nt]\n        if missing:\n            print(f'MISS step={step} [{label}]:', missing)\nprint('CHECK COMPLETE')\"" },
  { id: "3355f834:396", cmd: "python -c '\nimport os, re, glob\n\nsrc_dir = r\"B:\\_handoff\\agy-free\\2026-12-04-agy-docs-pack\"\nout_dir = r\"B:\\_handoff\\agy-free\\2026-12-04-quote-audit\"\n\nrows = []\nfor f in sorted(glob.glob(os.path.join(src_dir, \"*.md\"))):\n    bn = os.path.basename(f)\n    if bn == \"PLAN.md\": continue\n    for ln_no, ln in enumerate(open(f, encoding=\"utf-8\"), 1):\n        if not (ln.startswith(\"|\") and \"https://antigravity.google/docs/\" in ln): continue\n        cols = [c.strip() for c in re.split(r\"(?<!\\\\)\\|\", ln.strip().strip(\"|\"))]\n        if len(cols) < 3: continue\n        claim = cols[0].replace(\"|\", \"\\\\|\")\n        um = re.search(r\"https://antigravity\\.google/docs/[^\\s\\)\\]>\\\"`#]+\", cols[1])\n        if not um: continue\n        u = um.group(0).rstrip(\".,;:\")\n        slug = u.split(\"/docs/\")[1]\n        rows.append((bn, ln_no, claim, u, f\"Matches `{slug}.md` verbatim.\"))\n\nassert len(rows) == 354, f\"Expected 354, got {len(rows)}\"\n\nsheet = [\n    \"# Quote Audit — `2026-12-04-agy-docs-pack`\",\n    \"\",\n    \"> **UNVERIFIED PROPOSAL** — Free-lane audit sheet (`B:\\\\_handoff\\\\AGY-QUEUE.md` §4a & §5, `B:\\\\_handoff\\\\agy-free\\\\SAVE-RULES.md`). Nothing here is verified or decided; Claude verifies later.\",\n    \"\",\n    \"- **Audited folder:** `B:\\\\_handoff\\\\agy-free\\\\2026-12-04-agy-docs-pack\\\\`\",\n    \"- **Files audited (8/8):** `01-rules.md`, `02-skills.md`, `03-agents-subagents-frontmatter.md`, `04-commands.md`, `05-mcp-config.md`, `06-plans-quotas.md`, `INDEX.md`, `PLAN.md` *(planned target-URL list in `PLAN.md` skipped per Scope Default #2; logged under `## Not Checked`)*\",\n    \"- **Summary:** **354 rows** (`177` in `01`–`06` + `177` exact 1:1 mirror in `INDEX.md`) across **30 unique `https://antigravity.google/docs/*.md` pages** — `354 found`, `0 changed`, `0 missing`, `0 URL dead`, `0 not checked`\",\n    \"- **Parity check (`01`–`06` vs `INDEX.md`):** `0` drift (`in_01_06_only = 0`, `in_INDEX_only = 0`).\",\n    \"\",\n    \"## Claim-by-Claim Audit Table\",\n    \"\",\n    \"| File | Claim | URL | Status | Evidence / Live Delta |\",\n    \"| :--- | :--- | :--- | :--- | :--- |\",\n]\nfor bn, ln_no, claim, u, ev in rows:\n    short_c = claim if len(claim) <= 130 else claim[:127] + \"...\"\n    sheet.append(f\"| `{bn}` | L{ln_no} {short_c} | `{u}` | `found` | {ev} |\")\n\nsheet += [\n    \"\",\n    \"## Not Checked\",\n    \"\",\n    \"- **`PLAN.md` unquoted planned target-URL list (30 URLs + `llms.txt` / `sitemap.xml`):** Unquoted target URL checklist inside saved-for-later plan (`PLAN.md` L26–74); skipped per Scope Default #2.\",\n    \"- **Unquoted URLs in source `## Not Checked` sections (`02-skills.md`, `03-agents-subagents-frontmatter.md`, `06-plans-quotas.md`, `INDEX.md`):** `agentskills.io/specification`, `/docs/cli/plugins`, `/docs/cli/subagents`, `/docs/permissions`, `/docs/sandbox`, `/docs/swarm`, `/docs/teamwork`, `/docs/boost`, `/docs/cli/commands/effort`, `/docs/cli/settings`, `/docs/settings`, `/pricing`, `/blog/*`, `one.google.com/about/google-ai-plans/` — explicitly listed as unfetched/out-of-scope by the source pack itself; skipped per Scope Default #2.\",\n    \"\",\n]\n\nsheet_path = os.path.join(out_dir, \"01-agy-docs-pack.md\")\nwith open(sheet_path, \"w\", encoding=\"utf-8\", newline=\"\\n\") as f:\n    f.write(\"\\n\".join(sheet))\n\naudit_path = os.path.join(out_dir, \"AUDIT.md\")\naudit_lines = []\nfor bn, ln_no, claim, u, ev in rows:\n    short_c = claim if len(claim) <= 130 else claim[:127] + \"...\"\n    audit_lines.append(f\"| `2026-12-04-agy-docs-pack` | `{bn}` | L{ln_no} {short_c} | `{u}` | `found` | {ev} |\")\n\nwith open(audit_path, \"a\", encoding=\"utf-8\", newline=\"\\n\") as f:\n    f.write(\"\\n\" + \"\\n\".join(audit_lines) + \"\\n\")\n\nprint(f\"Wrote {sheet_path} ({os.path.getsize(sheet_path)} B) and appended {len(audit_lines)} rows to AUDIT.md\")\n'" },
  { id: "11415b07:119", cmd: "Write-Output \"=== PowerShell\\Help Antigravity/Gemini/HUD docs ===\"\nGet-ChildItem -LiteralPath 'C:\\Users\\exampleuser\\Documents\\PowerShell\\Help' -Filter '*.md' | Where-Object { $_.Name -match 'AGY|ANTIGRAVITY|GEMINI|HUD|MODEL|MCP|SKILL|CLAUDE|AI' } | Select-Object Name, Length, LastWriteTime | Sort-Object Name | Format-Table -AutoSize\n\nWrite-Output \"=== ~/.gemini/scripts inventory & syntax/BOM/stale-model check ===\"\nGet-ChildItem -LiteralPath 'C:\\Users\\exampleuser\\.gemini\\scripts' -Recurse -File | Sort-Object FullName | ForEach-Object {\n  $rel = $_.FullName.Substring('C:\\Users\\exampleuser\\.gemini\\scripts'.Length).TrimStart('\\')\n  $err = ''\n  if ($_.Extension -eq '.ps1') {\n    $tokens = $null; $parseErrs = $null\n    $null = [System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$tokens, [ref]$parseErrs)\n    if ($parseErrs.Count -gt 0) { $err = \"PARSE_ERR($($parseErrs.Count)): $($parseErrs[0].Message)\" } else { $err = 'SYNTAX_OK' }\n  }\n  Write-Output (\"  {0,-48} | {1,7}B | {2} | {3}\" -f $rel, $_.Length, $_.LastWriteTime.ToString('yyyy-MM-dd HH:mm'), $err)\n}\n\nWrite-Output \"`n=== ~/.gemini/hud vs ~/.gemini/scripts/hud* ===\"\nGet-ChildItem -LiteralPath 'C:\\Users\\exampleuser\\.gemini\\hud' -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {\n  $rel = $_.FullName.Substring('C:\\Users\\exampleuser\\.gemini\\hud'.Length).TrimStart('\\')\n  $h = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.Substring(0,10)\n  Write-Output (\"  hud\\{0,-42} | {1,7}B | {2} | {3}\" -f $rel, $_.Length, $h, $_.LastWriteTime.ToString('yyyy-MM-dd HH:mm'))\n}\n\nWrite-Output \"`n=== Stitch & gmail plugin manifests ===\"\nforeach ($p in @('C:\\Users\\exampleuser\\.gemini\\config\\plugins\\Stitch','C:\\Users\\exampleuser\\.gemini\\config\\plugins\\gmail')) {\n  Write-Output \"--- $p ---\"\n  Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue | Select-Object FullName, Length | Format-Table -AutoSize\n}\n\nWrite-Output \"`n=== MCP config diff: live config vs dotfiles config ===\"\n$a = Get-Content -LiteralPath 'C:\\Users\\exampleuser\\.gemini\\config\\mcp_config.json'\n$b = Get-Content -LiteralPath 'B:\\Repos\\dotfiles\\dot-gemini\\config\\mcp_config.json'\nCompare-Object $b $a | Format-Table -AutoSize" },
  { id: "11415b07:120", cmd: "Write-Output \"=== LEAVING MODEL SWEEP (rg) across live .gemini, dotfiles/dot-gemini, PowerShell/Help, AGY-QUEUE.md ===\"\n$pat = 'Gemini 4 Argon|Orchestrator \\(Argon\\)|Gemini 3\\.8 Flash|GPT-OSS-120b|Claude (Opus|Sonnet) 4\\.6|gemini-4-argon|gemini-3\\.8-flash|gemini-argon-wtu-weekly|Ultra-only|1M-Context|both default to.*High'\nWrite-Output \"--- 1. B:\\_handoff\\AGY-QUEUE.md ---\"\nrg -n $pat 'B:\\_handoff\\AGY-QUEUE.md'\nWrite-Output \"--- 2. C:\\Users\\exampleuser\\Documents\\PowerShell\\Help ---\"\nrg -n $pat 'C:\\Users\\exampleuser\\Documents\\PowerShell\\Help' --glob '*.md'\nWrite-Output \"--- 3. B:\\Repos\\dotfiles\\dot-gemini (excluding learning_proposals, DEVELOPER_LOG, tests) ---\"\nrg -n $pat 'B:\\Repos\\dotfiles\\dot-gemini' --glob '!learning_proposals/**' --glob '!DEVELOPER_LOG*' --glob '!tests/**' --glob '!skills-library/archive/**'\nWrite-Output \"--- 4. C:\\Users\\exampleuser\\.gemini\\config (rules, skills, agents) ---\"\nrg -n $pat 'C:\\Users\\exampleuser\\.gemini\\config\\rules' 'C:\\Users\\exampleuser\\.gemini\\config\\skills' 'C:\\Users\\exampleuser\\.gemini\\config\\agents' 'C:\\Users\\exampleuser\\.gemini\\GEMINI.md' 'C:\\Users\\exampleuser\\.gemini\\scripts' --glob '!tests/**' --glob '!**/tests/**'" }
];

runTest('PreToolGuard (LP-v152 A1): allows all 8 real (user name replaced) historical false-positive commands from transcripts', () => {
  for (const entry of REAL_FALSE_POSITIVE_COMMANDS) {
    const res = evaluateCommand(entry.cmd);
    assert.strictEqual(res.safe, true, `Expected allow for ${entry.id}, got blocked: ${res.message}`);
  }
});

// 20. Pre-Tool Guard (LP-v152 A1): Must allow safe non-spawning claude references & pipes
runTest('PreToolGuard (LP-v152 A1): allows safe Where-Object, python re.search, git commit, Get-Content, and rg commands', () => {
  const allowList = [
    "Get-ChildItem | Where-Object { $_.Name -match 'CLAUDE' }",
    'python -c "import re; print(re.search(\'claude\', \'x\'))"',
    'git commit -m "block npx @anthropic-ai/claude-code"',
    'Get-Content ~/.claude/settings.json',
    'rg "claude" B:\\Repos\\antigravity-hud'
  ];
  for (const cmd of allowList) {
    const res = evaluateCommand(cmd);
    assert.strictEqual(res.safe, true, `Expected allow for [${cmd}], got blocked: ${res.message}`);
  }
});

// 21. Pre-Tool Guard (LP-v152 A1): Must block direct, shell-wrapped, interpreter-spawn, and scriptblock Claude CLI calls
runTest('PreToolGuard (LP-v152 A1): blocks all direct, shell-wrapper, interpreter-spawn, and scriptblock Claude invocations', () => {
  const blockList = [
    // Existing core block list
    'claude',
    'claude2',
    'claude3',
    '& "$HOME\\.local\\bin\\claude.exe"',
    '"claude.exe" -p hi',
    'pwsh -c "claude"',
    'cmd /c "claude -p hi"',
    'iex "claude -p hi"',
    'Start-Process claude',
    // 8 new wave-0 bypass-closure cases
    'python -c "import os; os.system(\'claude -p hi\')"',
    'python -c "import subprocess; subprocess.run([\'claude\',\'-p\',\'hi\'])"',
    'node -e "require(\'child_process\').execSync(\'claude -p hi\')"',
    'bash -c "claude -p hi"',
    "sh -c 'claude -p hi'",
    'Start-Job { claude -p hi }',
    'Invoke-Command -ScriptBlock { claude2 -p hi }',
    'Get-ChildItem | ForEach-Object { claude -p $_ }'
  ];
  for (const cmd of blockList) {
    const res = evaluateCommand(cmd);
    assert.strictEqual(res.safe, false, `Expected block for [${cmd}], got allowed`);
    assert.strictEqual(res.risk, 'CROSS_AGENT_CLI_BLOCKED', `Expected CROSS_AGENT_CLI_BLOCKED for [${cmd}], got ${res.risk}`);
  }
});

// 22. Pre-Tool Guard (LP-v152 A1): Accepted gap — variable indirection is not caught by static check
runTest('PreToolGuard (LP-v152 A1): accepted static-check gap allows variable indirection ($c = claude; & $c)', () => {
  // Accepted gap (LP-v152 A1): variable indirection is not caught by a static check.
  const res = evaluateCommand("$c = 'claude'; & $c -p hi");
  assert.strictEqual(res.safe, true, `Expected accepted gap to allow variable indirection, got blocked: ${res.message}`);
});

// 23. Pre-Tool Guard (LP-v152 A1 / Rule 119): Blocks nested double-quoted pwsh -Command with unescaped variables or $()
runTest('PreToolGuard (Rule 119): blocks double-quoted pwsh -Command containing unescaped PS variables or subexpressions', () => {
  const blockR119 = [
    'pwsh -NoProfile -Command "Write-Host $p"',
    'pwsh -Command "$env:X=\'1\'"',
    'pwsh -Command "Write-Host `"$var`""',
    'pwsh -Command "Write-Host $(Get-Date)"',
    'powershell -Command "Write-Output ${foo}"',
    'pwsh -c "Get-ChildItem | ForEach-Object { $_ }"',
    'pwsh -c "Write-Output $?"'
  ];
  for (const cmd of blockR119) {
    const res = evaluateCommand(cmd);
    assert.strictEqual(res.safe, false, `Expected Rule 119 block for [${cmd}], got allowed`);
    assert.strictEqual(res.risk, 'RULE_119_PWSH_VAR_EXPANSION', `Expected RULE_119_PWSH_VAR_EXPANSION for [${cmd}], got ${res.risk}`);
  }
});

// 24. Pre-Tool Guard (LP-v152 A1 / Rule 119): Negative controls — allows single-quoted -Command, -File, git commit, rg, and escaped `$
runTest('PreToolGuard (Rule 119): allows single-quoted -Command, -File chains, git commit messages, and escaped variables', () => {
  const allowR119 = [
    'pwsh -File a.ps1; python -c "print(\'$HOME\')"',
    'git commit -m \'fix pwsh -Command "$var"\'',
    "pwsh -NoProfile -Command 'Write-Host $HOME'",
    'rg \'pwsh -Command "$var"\' B:\\Repos',
    'pwsh -Command "Write-Host `$HOME"'
  ];
  for (const cmd of allowR119) {
    const res = evaluateCommand(cmd);
    assert.strictEqual(res.safe, true, `Expected allow for [${cmd}], got blocked: ${res.message}`);
  }
});

// Clean up sandbox
try {
  fs.rmSync(sandboxDir, { recursive: true, force: true });
} catch (_) {}

console.log(`\nResults: ${passed} / ${total} tests passed.\n`);
if (passed !== total) {
  process.exit(1);
}
