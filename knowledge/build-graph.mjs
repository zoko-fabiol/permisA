#!/usr/bin/env node
// Graphe de connaissances local de CSW-Arcade : modules, exports, imports, messages entre pages
// (postMessage / événements netplay) et notes de décision (knowledge/notes/*.md, format Obsidian).
// Aucune dépendance, aucun envoi réseau. Incrémental : seuls les fichiers modifiés sont relus.
//
//   node knowledge/build-graph.mjs          mise à jour incrémentale
//   node knowledge/build-graph.mjs --full   tout relire (ignore le cache)
//
// Sorties : knowledge-graph.json (données) et knowledge-graph.data.js (les mêmes, lisibles par
// knowledge-graph.html ouvert directement depuis le disque, sans serveur).

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT_JSON = join(HERE, 'knowledge-graph.json');
const OUT_JS = join(HERE, 'knowledge-graph.data.js');
const CACHE_FILE = join(HERE, '.cache', 'files.json');
const NOTES_DIR = join(HERE, 'notes');
const FULL = process.argv.includes('--full');

// Réglages propres au projet : knowledge/config.json, facultatif. Exemple :
//   { "projet": "Mon projet", "sources": ["src", "functions/src"],
//     "categories": [["^functions/", "serveur"], ["/pages/", "composant"]],   (regex sur le chemin, dans l'ordre)
//     "alias": [{ "dans": "admin/", "prefixe": "@/", "vers": "admin/src/" }] }
const CONFIG = existsSync(join(HERE, 'config.json')) ? JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8')) : {};
const PROJECT = CONFIG.projet || 'CSW-Arcade';
// Dossiers indexés (le reste du dépôt : scripts ponctuels, archives, apps natives, n'est pas suivi).
const SOURCES = CONFIG.sources || ['src', 'cloudflare-worker/src', 'tests/netplay', 'public/app/stages'];
const CATEGORY_RULES = (CONFIG.categories || []).map(([re, cat]) => [new RegExp(re), cat]);
const ALIASES = CONFIG.alias || [];
const CODE_EXT = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'];
const SKIP_EXTRA = CONFIG.ignorer ? new RegExp(CONFIG.ignorer) : null;
const SKIP = { test: (rel) => /(^|\/)(node_modules|results|\.wrangler|dist|\.cache)(\/|$)|\.d\.ts$/.test(rel) || Boolean(SKIP_EXTRA?.test(rel)) };
const BUILTINS = new Set(['fs', 'path', 'url', 'crypto', 'http', 'https', 'os', 'child_process', 'events', 'stream', 'zlib', 'util', 'net', 'dgram', 'worker_threads', 'buffer', 'assert', 'readline', 'process', 'perf_hooks', 'timers']);

const toPosix = (p) => p.split('\\').join('/');
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

/* ----------------------------------------------------------------- fichiers */

function walk(dirRel, out) {
  const abs = join(ROOT, dirRel);
  if (!existsSync(abs)) return;
  for (const ent of readdirSync(abs, { withFileTypes: true })) {
    const rel = posix.join(dirRel, ent.name);
    if (SKIP.test(rel)) continue;
    if (ent.isDirectory()) walk(rel, out);
    else if ([...CODE_EXT, '.html'].some((e) => ent.name.endsWith(e))) out.push(rel);
  }
}

function category(rel) {
  if (rel.endsWith('.json')) return 'donnees';
  for (const [re, cat] of CATEGORY_RULES) if (re.test(rel)) return cat;
  if (rel.startsWith('cloudflare-worker/')) return 'worker';
  if (rel.startsWith('tests/')) return 'tests';
  if (rel.startsWith('public/app/stages/')) return 'scene';
  if (/^src\/(App|main)\.jsx$/.test(rel)) return 'app';
  if (rel.startsWith('src/components/')) return 'composant';
  if (rel.startsWith('src/hooks/')) return 'hook';
  if (rel.startsWith('src/services/')) return 'service';
  if (rel.startsWith('src/server/')) return 'serveur';
  if (rel.startsWith('src/data/')) return 'donnees';
  return 'utilitaire';
}

/* ------------------------------------------------------------------ analyse */

// Premier commentaire du fichier (souvent la description en français), sans les marques.
function firstComment(text) {
  const head = text.replace(/^\uFEFF/, '').slice(0, 4000);
  const block = /^\s*(?:(?:import|'use|"use)[^\n]*\n\s*)*\/\*\*?([\s\S]*?)\*\//.exec(head);
  const lines = /^\s*(?:(?:import|'use|"use)[^\n]*\n\s*)*((?:\/\/[^\n]*\n\s*){1,8})/.exec(head);
  const html = /<!--([\s\S]*?)-->/.exec(head);
  let raw = '';
  if (lines && (!block || lines.index <= block.index)) raw = lines[1].replace(/^\s*\/\/ ?/gm, '');
  else if (block) raw = block[1].replace(/^\s*\* ?/gm, '');
  else if (html) raw = html[1];
  // Court pour rester économe en jetons : le fichier lui-même fait foi pour le détail
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length > 360 ? `${flat.slice(0, 357).replace(/\s+\S*$/, '')}…` : flat;
}

function parseCode(rel, text) {
  const imports = new Set();
  const add = (s) => s && imports.add(s);
  let m;
  const reImport = /(?:^|[\s;])import\s+(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"\n]+)['"]/g;
  const reExportFrom = /export\s+(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+['"]([^'"\n]+)['"]/g;
  const reDyn = /import\(\s*['"]([^'"\n]+)['"]\s*\)/g;
  const reReq = /require\(\s*['"]([^'"\n]+)['"]\s*\)/g;
  const reScript = /<script[^>]*\ssrc=["']([^"']+)["']/g;
  for (const re of [reImport, reExportFrom, reDyn, reReq, reScript]) while ((m = re.exec(text))) add(m[1]);

  const exports = new Map();
  const kindOf = (name, base) => (/^use[A-Z]/.test(name) ? 'hook' : /^[A-Z]/.test(name) && rel.endsWith('.jsx') ? 'composant' : base);
  const put = (name, base) => name && name !== 'default' && !exports.has(name) && exports.set(name, kindOf(name, base));
  const reFn = /export\s+(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/g;
  const reConst = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  const reClass = /export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/g;
  const reList = /export\s*\{([^}]*)\}(?!\s*from)/g;
  while ((m = reFn.exec(text))) put(m[1], 'fonction');
  while ((m = reConst.exec(text))) put(m[1], 'constante');
  while ((m = reClass.exec(text))) put(m[1], 'classe');
  while ((m = reList.exec(text))) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop().trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) put(name, 'fonction');
    }
  }

  // Protocole entre pages (application ↔ iframe du jeu, pairs netplay, worker) : types en MAJUSCULES.
  const sends = new Set();
  const recvs = new Set();
  const T = "['\"]([A-Z][A-Z0-9]*_[A-Z0-9_]+)['\"]";
  for (const re of [new RegExp(`\\btype:\\s*${T}`, 'g'), new RegExp(`\\bnotifyParent\\(\\s*${T}`, 'g'), new RegExp(`\\bevent:\\s*${T}`, 'g')])
    while ((m = re.exec(text))) sends.add(m[1]);
  for (const re of [new RegExp(`\\.(?:type|event)\\s*===?\\s*${T}`, 'g'), new RegExp(`\\bcase\\s+${T}\\s*:`, 'g'), new RegExp(`\\b(?:type|event)\\s*===?\\s*${T}`, 'g')])
    while ((m = re.exec(text))) recvs.add(m[1]);

  return {
    lines: text.split('\n').length,
    desc: firstComment(text),
    imports: [...imports],
    exports: [...exports].map(([name, kind]) => ({ name, kind })),
    sends: [...sends].sort(),
    recvs: [...recvs].sort(),
  };
}

/* --------------------------------------------------------------- résolution */

function resolveImport(fromRel, spec, known) {
  const alias = ALIASES.find((a) => fromRel.startsWith(a.dans || '') && spec.startsWith(a.prefixe));
  if (alias) spec = `/${alias.vers}${spec.slice(alias.prefixe.length)}`;
  if (spec.startsWith('.') || spec.startsWith('/')) {
    const bases = spec.startsWith('/')
      ? [toPosix(posix.join('public', spec)), toPosix(spec.slice(1))]
      : [posix.normalize(posix.join(posix.dirname(fromRel), spec))];
    for (const base of bases) {
      const tries = [base, ...CODE_EXT.map((e) => base + e), ...CODE_EXT.map((e) => `${base}/index${e}`)];
      for (const t of tries) {
        if (known.has(t)) return { id: t };
        if (/\.(json|css|html)$/.test(t) && existsSync(join(ROOT, t))) return { id: t, external: t.endsWith('.json') ? 'data' : 'asset' };
      }
    }
    return null;
  }
  if (spec.startsWith('http')) return null;
  const bare = spec.replace(/^node:/, '');
  if (spec.startsWith('node:') || BUILTINS.has(bare.split('/')[0])) return { id: 'pkg:node', pkg: 'node (intégré)' };
  const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
  return { id: `pkg:${name}`, pkg: name };
}

/* -------------------------------------------------------------------- notes */

function parseFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { data: {}, body: src };
  const data = {};
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key) {
      (data[key] = Array.isArray(data[key]) ? data[key] : []).push(item[1].trim().replace(/^['"]|['"]$/g, ''));
      continue;
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const v = kv[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) data[key] = v.slice(1, -1).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    else data[key] = v === '' ? [] : v.replace(/^['"]|['"]$/g, '');
  }
  return { data, body: src.slice(m[0].length) };
}

function readNotes() {
  if (!existsSync(NOTES_DIR)) return [];
  const out = [];
  const walkNotes = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) walkNotes(abs);
      else if (ent.name.endsWith('.md')) {
        const { data, body } = parseFrontmatter(readFileSync(abs, 'utf8'));
        const slug = ent.name.replace(/\.md$/, '');
        const title = data.titre || /^#\s+(.+)$/m.exec(body)?.[1] || slug;
        out.push({ slug, data, body: body.trim(), title, file: toPosix(posix.join('knowledge/notes', toPosix(abs.slice(NOTES_DIR.length + 1)))) });
      }
    }
  };
  walkNotes(NOTES_DIR);
  return out;
}

/* -------------------------------------------------------------- construction */

const cache = !FULL && existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, 'utf8')) : {};
const files = [];
for (const s of SOURCES) walk(s, files);
files.sort();
const known = new Set(files);
const nextCache = {};
let reparsed = 0;
const parsed = {};
for (const rel of files) {
  const st = statSync(join(ROOT, rel));
  const prev = cache[rel];
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
    parsed[rel] = prev.data;
  } else {
    parsed[rel] = parseCode(rel, readFileSync(join(ROOT, rel), 'utf8'));
    reparsed += 1;
  }
  nextCache[rel] = { mtimeMs: st.mtimeMs, size: st.size, data: parsed[rel] };
}

const nodes = new Map();
const edges = [];
const edgeKeys = new Set();
const addNode = (n) => (nodes.has(n.id) ? Object.assign(nodes.get(n.id), n) : nodes.set(n.id, n), nodes.get(n.id));
const addEdge = (source, target, kind) => {
  const k = `${source}>${target}>${kind}`;
  if (source === target || edgeKeys.has(k)) return;
  edgeKeys.add(k);
  edges.push({ source, target, kind });
};

for (const rel of files) {
  const p = parsed[rel];
  addNode({
    id: rel,
    label: rel.split('/').pop(),
    cat: category(rel),
    path: rel,
    group: posix.dirname(rel),
    lines: p.lines,
    desc: p.desc,
    exports: p.exports,
  });
  for (const ex of p.exports) {
    const id = `fn:${rel}#${ex.name}`;
    addNode({ id, label: ex.name, cat: 'fonction', kind: ex.kind, path: rel, group: posix.dirname(rel) });
    addEdge(rel, id, 'définit');
  }
}

for (const rel of files) {
  for (const spec of parsed[rel].imports) {
    const r = resolveImport(rel, spec, known);
    if (!r) continue;
    if (r.pkg) addNode({ id: r.id, label: r.pkg, cat: 'paquet', group: 'paquets' });
    else if (r.external === 'data') addNode({ id: r.id, label: r.id.split('/').pop(), cat: 'donnees', path: r.id, group: posix.dirname(r.id) });
    else if (r.external === 'asset') continue;
    addEdge(rel, r.id, 'importe');
  }
}

// Messages : on ne garde que ceux qui relient au moins deux fichiers (un vrai protocole).
const msgFiles = new Map();
for (const rel of files) {
  for (const t of parsed[rel].sends) (msgFiles.get(t) || msgFiles.set(t, { s: new Set(), r: new Set() }).get(t)).s.add(rel);
  for (const t of parsed[rel].recvs) (msgFiles.get(t) || msgFiles.set(t, { s: new Set(), r: new Set() }).get(t)).r.add(rel);
}
for (const [type, { s, r }] of [...msgFiles].sort()) {
  const all = new Set([...s, ...r]);
  if (all.size < 2 || !s.size || !r.size) continue;
  const id = `msg:${type}`;
  addNode({ id, label: type, cat: 'message', group: 'messages' });
  for (const f of s) addEdge(f, id, 'envoie');
  for (const f of r) addEdge(id, f, 'reçoit');
}

// Notes (décisions, règles, bugs résolus) et leurs liens vers le code et entre elles.
const notes = readNotes();
const NOTE_CATS = { decision: 'decision', décision: 'decision', regle: 'regle', règle: 'regle', bug: 'bug', note: 'note', architecture: 'note' };
const warnings = [];
for (const n of notes) {
  addNode({
    id: `note:${n.slug}`,
    label: n.title,
    cat: NOTE_CATS[String(n.data.type || 'note').toLowerCase()] || 'note',
    path: n.file,
    group: 'notes',
    date: n.data.date || '',
    tags: [].concat(n.data.tags || []),
    body: n.body,
  });
}
for (const n of notes) {
  for (const f of [].concat(n.data.fichiers || [])) {
    const id = toPosix(f);
    if (nodes.has(id)) addEdge(`note:${n.slug}`, id, 'concerne');
    else warnings.push(`${n.file} : fichier introuvable dans le graphe « ${f} »`);
  }
  const links = [...n.body.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)].map((m) => m[1].trim());
  for (const l of [...links, ...[].concat(n.data.liens || [])]) {
    if (nodes.has(`note:${l}`)) addEdge(`note:${n.slug}`, `note:${l}`, 'lien');
    else if (nodes.has(l)) addEdge(`note:${n.slug}`, l, 'concerne');
    else warnings.push(`${n.file} : lien vers rien « ${l} »`);
  }
}

/* ----------------------------------------------------------------- écriture */

const nodeList = [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id));
edges.sort((a, b) => `${a.source}${a.target}${a.kind}`.localeCompare(`${b.source}${b.target}${b.kind}`));
const contentHash = sha(JSON.stringify([nodeList, edges, PROJECT, CONFIG.libelles || {}]));
const previous = existsSync(OUT_JSON) ? JSON.parse(readFileSync(OUT_JSON, 'utf8')) : null;
const counts = nodeList.reduce((acc, n) => ((acc[n.cat] = (acc[n.cat] || 0) + 1), acc), {});

mkdirSync(dirname(CACHE_FILE), { recursive: true });
writeFileSync(CACHE_FILE, JSON.stringify(nextCache));

if (previous?.meta?.hash === contentHash) {
  console.log(`Graphe déjà à jour (${files.length} fichiers, ${reparsed} relus).`);
} else {
  const graph = {
    meta: { projet: PROJECT, libelles: CONFIG.libelles || {}, hash: contentHash, genere: new Date().toISOString(), sources: SOURCES, compte: counts, liens: edges.length },
    nodes: nodeList,
    edges,
  };
  const json = JSON.stringify(graph, null, 1);
  writeFileSync(OUT_JSON, json);
  writeFileSync(OUT_JS, `// Généré par build-graph.mjs : ne pas modifier.\nwindow.__KG__ = ${json};\n`);
  const before = new Set((previous?.nodes || []).map((n) => n.id));
  const after = new Set(nodeList.map((n) => n.id));
  const added = [...after].filter((id) => !before.has(id));
  const removed = [...before].filter((id) => !after.has(id));
  console.log(`Graphe mis à jour : ${nodeList.length} nœuds, ${edges.length} liens (${files.length} fichiers, ${reparsed} relus).`);
  if (previous) console.log(`  +${added.length} / -${removed.length} nœuds${added.length ? ` · nouveaux : ${added.slice(0, 8).join(', ')}${added.length > 8 ? '…' : ''}` : ''}`);
  console.log('  ' + Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · '));
}
for (const w of warnings) console.warn(`  ⚠ ${w}`);
