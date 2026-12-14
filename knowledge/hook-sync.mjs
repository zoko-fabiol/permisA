// Appelé par le hook PostToolUse de Claude Code (.claude/settings.local.json) après chaque Edit/Write.
// 1. Met à jour knowledge/knowledge-graph.json (incrémental, ~200 ms) si le fichier touché y est indexé.
// 2. Programme « graphify update . » (AST local, sans IA, ~5 s) en arrière-plan, regroupé : une seule
//    mise à jour 8 s après la dernière modification de code, jamais deux en même temps.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CACHE = resolve(HERE, '.cache');
const STAMP = resolve(CACHE, 'graphify-stamp');
const LOCK = resolve(CACHE, 'graphify-lock');
const DEBOUNCE_MS = 8000;

const CONFIG = existsSync(resolve(HERE, 'config.json')) ? JSON.parse(readFileSync(resolve(HERE, 'config.json'), 'utf8')) : {};
const SOURCES = CONFIG.sources || ['src', 'cloudflare-worker/src', 'tests/netplay', 'public/app/stages'];
const WATCHED = [...SOURCES.map((s) => `${s}/`), 'knowledge/notes/'];
const IGNORED = ['tests/netplay/results/', 'tests/netplay/node_modules/'];
const CODE = /\.(m?jsx?|cjs|tsx?|html|cpp|cc|c|hpp|h|kt|java|gradle|py|ps1)$/i;
const NOT_CODE_DIRS = /^(knowledge|graphify-out|node_modules|dist|dist-electron|release|\.claude|\.git)\//;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Mode différé : lancé détaché par l'appel principal ci-dessous -------------------------------
if (process.argv[2] === '--graphify-later') {
  const mine = process.argv[3];
  await sleep(DEBOUNCE_MS);
  const latest = () => (existsSync(STAMP) ? readFileSync(STAMP, 'utf8') : '');
  if (latest() !== mine) process.exit(0); // une modification plus récente a pris le relais
  try {
    if (existsSync(LOCK) && Date.now() - statSync(LOCK).mtimeMs < 120000) process.exit(0);
  } catch {
    /* verrou disparu entre-temps */
  }
  writeFileSync(LOCK, String(process.pid));
  try {
    let before;
    do {
      before = latest();
      spawnSync('graphify', ['update', '.'], {
        cwd: ROOT,
        stdio: 'ignore',
        windowsHide: true,
        shell: process.platform === 'win32',
        env: { ...process.env, GRAPHIFY_BACKEND: 'none', GRAPHIFY_QUERY_LOG_DISABLE: '1' },
        timeout: 120000,
      });
    } while (latest() !== before); // des fichiers ont encore changé pendant la mise à jour
  } finally {
    rmSync(LOCK, { force: true });
  }
  process.exit(0);
}

// --- Appel du hook ------------------------------------------------------------------------------
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let file = '';
try {
  const input = JSON.parse(raw.replace(/^﻿/, '').trim() || '{}');
  file = input.tool_input?.file_path || input.tool_input?.notebook_path || input.tool_response?.filePath || '';
} catch {
  process.exit(0);
}
if (!file) process.exit(0);
const rel = relative(ROOT, resolve(file)).replace(/\\/g, '/');
if (rel.startsWith('..')) process.exit(0);

// Graphify : seulement pour du code, et seulement s'il est installé et que son graphe existe déjà
if (CODE.test(rel) && !NOT_CODE_DIRS.test(rel) && existsSync(resolve(ROOT, 'graphify-out', 'graph.json'))) {
  mkdirSync(CACHE, { recursive: true });
  const stamp = `${Date.now()}-${process.pid}`;
  writeFileSync(STAMP, stamp);
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--graphify-later', stamp], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

if (!WATCHED.some((p) => rel.startsWith(p)) || IGNORED.some((p) => rel.startsWith(p))) process.exit(0);
if (!process.env.KG_HOOK_DEBUG) console.log = () => {};
await import('./build-graph.mjs');
