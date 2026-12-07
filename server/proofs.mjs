// The proofs, as the site may speak of them.
//
// Three things decide what is said, and nothing else does:
//   lean/Thus.lean, lean/Thus/*.lean, lean/Main.lean   the sources: every module's definitions, its theorems, and the kernel program
//   lean/manifest.json                                 written only by `npm run lean:build` after Lean has built every file: the Lean
//                                                      version, the hash of each source, and the axioms each theorem rests on
//   this file                                          reads both and says "proven" of a theorem only when the manifest names it on
//                                                      nothing but Lean's own axioms AND every source still has the hash that was checked
// The words shown for a theorem or a promise are its own doc comment in the Lean file. There is no second list to keep in step.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { LEAN_DIR } from './kernel.mjs';
import { officialOf } from '../src/lib/toolchain.mjs';

export { officialOf };

export const ALLOWED_AXIOMS = ['propext', 'Classical.choice', 'Quot.sound'];
export const MANIFEST_VERSION = 1;
/** What a file of proofs may not contain: each of these is a way to state a thing without proving it, or to change what the words mean. */
export const FORBIDDEN_WORDS = ['sorry', 'admit', 'native_decide', 'axiom', 'unsafe', 'implemented_by', 'extern', 'opaque', 'partial', 'set_option', 'macro', 'syntax', 'elab', 'run_cmd', 'initialize', 'notation', 'attribute'];

/** The modules, in the order the site shows them. The words about each are the first paragraph of its own file. */
export const MODULES = [
  { id: 'block0', name: 'Block 0', file: 'Thus/Block0.lean' },
  { id: 'fee', name: 'Fee', file: 'Thus/Fee.lean' },
  { id: 'schedule', name: 'Schedule', file: 'Thus/Schedule.lean' },
  { id: 'shield', name: 'Shield', file: 'Thus/Shield.lean' },
  { id: 'shares', name: 'Shares', file: 'Thus/Shares.lean' },
  { id: 'guard', name: 'Guard', file: 'Thus/Guard.lean' },
  { id: 'vault', name: 'Vault', file: 'Thus/Vault.lean' },
  { id: 'graduation', name: 'Graduation', file: 'Thus/Graduation.lean' },
  { id: 'launch', name: 'Launch', file: 'Thus/Launch.lean' },
  { id: 'basic', name: 'Arithmetic', file: 'Thus/Basic.lean' },
];

export const sha256 = text => createHash('sha256').update(String(text).replace(/\r/g, '')).digest('hex');

/** What THUS Lean's audit walked, as the manifest holds it, or null: a manifest written before there was an audit has none. */
function libraryOf(man) {
  const l = man?.library; if (!l || !Number.isInteger(l.declarations) || !Number.isInteger(l.modules)) return null;
  return { declarations: l.declarations, modules: l.modules, inToolchain: l.inToolchain === true };
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r/g, '');

/** Programs compiled from the library that are not part of what the manifest pins as the theorems' files. */
export const PROGRAMS = ['Model.lean'];

/** Every Lean source, as paths under lean/, sorted. */
export function leanFiles(dir = LEAN_DIR) {
  const mods = fs.readdirSync(path.join(dir, 'Thus')).filter(f => f.endsWith('.lean')).sort().map(f => `Thus/${f}`);
  return ['Main.lean', 'Thus.lean', ...mods];
}
export function hashSources(dir = LEAN_DIR) { return Object.fromEntries(leanFiles(dir).map(f => [f, sha256(read(dir, f))])); }

/** Lean source without its comments (block comments nest; a string may hold a `--`). */
export function stripLeanComments(text) {
  let out = '', depth = 0, inString = false;
  for (let i = 0; i < text.length; i++) {
    const two = text.slice(i, i + 2);
    if (depth === 0 && !inString && two === '--') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (!inString && two === '/-') { depth++; i++; continue; }
    if (depth > 0 && two === '-/') { depth--; i++; continue; }
    if (depth > 0) { if (text[i] === '\n') out += '\n'; continue; }
    if (text[i] === '"' && text[i - 1] !== '\\') inString = !inString;
    out += text[i];
  }
  return out;
}

/** How a line that states a theorem begins: `theorem`, after any attributes (`@[simp] theorem`) and `protected`. Lean's own audit is held
 *  against what this finds (`npm run lean:build`), so a form it does not know stops the build instead of going uncounted. */
const THEOREM_HEAD = /^(?:@\[[^\]]*\]\s*)*(?:protected\s+)?theorem\s+/;
const THEOREM_LINE = new RegExp(`${THEOREM_HEAD.source}([^\\s:({\\[]+)`);

/** The theorems a Lean file states: `[{ name, short, doc, statement, line }]`, names qualified by the namespaces they stand in. */
export function leanTheorems(text) {
  const lines = text.split('\n'); const out = []; const ns = []; let doc = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; let m;
    if ((m = line.match(/^namespace\s+(\S+)/))) { ns.push(m[1]); continue; }
    if ((m = line.match(/^end\s+(\S+)/))) { if (ns[ns.length - 1] === m[1]) ns.pop(); continue; }
    if (line.startsWith('/--')) { const parts = []; let j = i; for (; j < lines.length; j++) { parts.push(lines[j]); if (lines[j].includes('-/')) break; } doc = parts.join(' ').replace(/^\/--\s*/, '').replace(/\s*-\/\s*$/, '').replace(/\s+/g, ' ').trim(); i = j; continue; }
    if (/^@\[[^\]]*\]\s*$/.test(line)) continue; /* an attribute on a line of its own: the doc comment above it still belongs to what follows */
    if ((m = line.match(THEOREM_LINE))) {
      const parts = []; let j = i; for (; j < lines.length; j++) { parts.push(lines[j]); if (/:=/.test(lines[j])) break; }
      const whole = parts.join('\n'); const statement = whole.slice(0, whole.indexOf(':=')).replace(THEOREM_HEAD, '').trimEnd();
      out.push({ name: [...ns, m[1]].join('.'), short: m[1], doc: doc || '', statement, line: i + 1 }); doc = null; i = j; continue;
    }
    if (line.trim() && !line.startsWith(' ')) doc = null; /* a doc comment belongs to what follows it at once */
  }
  return out;
}

/** The promises of a structure in Thus/Launch.lean (`Promises`, or `ChainPromises` for a coin on chain): `[{ id, module, words, statement }]`,
 *  in the order they are written. */
export function leanPromises(text, structure = 'Promises') {
  const lines = text.split('\n'); const start = lines.findIndex(l => new RegExp(`^structure ${structure}\\b`).test(l)); if (start < 0) return [];
  const out = []; let doc = '';
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]; if (line.trim() && !line.startsWith('  ')) break;
    let m;
    if ((m = line.match(/^ {2}\/--\s*(.*?)\s*-\/\s*$/))) { doc = m[1]; continue; }
    if ((m = line.match(/^ {2}([a-z0-9_]+) :\s*(.*)$/i))) {
      const parts = [m[2]]; while (i + 1 < lines.length && /^ {4}\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      const [module, ...rest] = doc.split(' · '); out.push({ id: m[1], module: rest.length ? module : '', words: rest.length ? rest.join(' · ') : doc, statement: parts.join('\n').trim() }); doc = '';
    }
  }
  return out;
}

/** A module's own words about itself: the first paragraph of its file's opening comment, without the brand. */
export function leanSummary(text) {
  const m = text.match(/^\/-\n([\s\S]*?)\n-\//); if (!m) return '';
  return m[1].split(/\n\s*\n/)[0].replace(/\s+/g, ' ').replace(/^THUS · /, '').trim();
}

/** What is wrong with the sources as they stand, in words; an empty list when nothing is. No Lean needed. */
export function lintProofs(dir = LEAN_DIR) {
  const problems = []; const files = leanFiles(dir); const seen = new Map();
  for (const m of MODULES) if (!files.includes(m.file)) problems.push(`${m.file} is listed as a module and is not there`);
  for (const f of files) {
    const text = read(dir, f); const code = stripLeanComments(text);
    for (const w of FORBIDDEN_WORDS) { if (f === 'Main.lean' && w !== 'sorry' && w !== 'admit' && w !== 'native_decide' && w !== 'axiom' && w !== 'unsafe') continue; if (new RegExp(`(^|[^A-Za-z0-9_.'])${w}([^A-Za-z0-9_']|$)`, 'm').test(code)) problems.push(`${f} uses \`${w}\``); }
    for (const imp of code.matchAll(/^import\s+(\S+)/gm)) if (!/^Thus(\.|$)/.test(imp[1])) problems.push(`${f} imports ${imp[1]}: the proofs stand on Lean's core library alone`);
    for (const t of leanTheorems(text)) { if (seen.has(t.name)) problems.push(`${t.name} is stated in ${seen.get(t.name)} and in ${f}`); seen.set(t.name, f); }
  }
  /* the model program (lean/Model.lean) is not one of the theorems' own files and the manifest does not pin it as one: it is a program
     compiled from them, held to the rules of the kernel program, and it states no theorem of its own */
  for (const f of PROGRAMS) {
    if (!fs.existsSync(path.join(dir, f))) continue; const text = read(dir, f); const code = stripLeanComments(text);
    for (const w of ['sorry', 'admit', 'native_decide', 'axiom', 'unsafe']) if (new RegExp(`(^|[^A-Za-z0-9_.'])${w}([^A-Za-z0-9_']|$)`, 'm').test(code)) problems.push(`${f} uses \`${w}\``);
    for (const imp of code.matchAll(/^import\s+(\S+)/gm)) if (!/^Thus(\.|$)/.test(imp[1])) problems.push(`${f} imports ${imp[1]}: the model program stands on the theorems' own library alone`);
    if (leanTheorems(text).length) problems.push(`${f} states a theorem: theorems live in the library, where Lean's audit walks them`);
  }
  if (!seen.has('Thus.thus')) problems.push('Thus/Launch.lean does not state the theorem `thus`');
  if (!seen.has('Thus.thus_onchain')) problems.push('Thus/Launch.lean does not state the theorem `thus_onchain`');
  if (!leanPromises(read(dir, 'Thus/Launch.lean')).length) problems.push('Thus/Launch.lean states no promises');
  if (!leanPromises(read(dir, 'Thus/Launch.lean'), 'ChainPromises').length) problems.push('Thus/Launch.lean states no promises for a coin on chain');
  return { ok: problems.length === 0, problems, files: files.length, theorems: seen.size };
}

/** lean/manifest.json, or null when there is none; `{ problem }` when it cannot be read. */
export function readManifest(dir = LEAN_DIR) {
  const file = path.join(dir, 'manifest.json'); if (!fs.existsSync(file)) return null;
  try { const m = JSON.parse(fs.readFileSync(file, 'utf8')); if (m.version !== MANIFEST_VERSION || typeof m.sources !== 'object' || typeof m.theorems !== 'object') return { problem: 'lean/manifest.json is not a manifest this version reads' }; return m; }
  catch { return { problem: 'lean/manifest.json cannot be read' }; }
}

/** Everything the Proofs page shows. `checked` is null unless Lean checked exactly the files that are here now. */
export function proofsView({ dir = LEAN_DIR } = {}) {
  const man = readManifest(dir); const sources = hashSources(dir); const usable = man && !man.problem;
  const stale = usable ? Object.keys({ ...sources, ...man.sources }).filter(f => sources[f] !== man.sources[f]) : [];
  const current = Boolean(usable && stale.length === 0);
  const proven = name => current && Array.isArray(man.theorems[name]) && man.theorems[name].every(a => ALLOWED_AXIOMS.includes(a));
  const modules = MODULES.map(m => {
    const text = read(dir, m.file);
    const theorems = leanTheorems(text).map(t => { const [tag, ...rest] = t.doc.split(' · '); const tagged = rest.length > 0 && /^[A-Z]\d+$/.test(tag); return { name: t.name, short: t.short, tag: tagged ? tag : '', words: tagged ? rest.join(' · ') : t.doc, statement: t.statement, line: t.line, axioms: current ? (man.theorems[t.name] || null) : null, proven: proven(t.name) }; });
    return { ...m, summary: leanSummary(text), sha256: sources[m.file], theorems };
  });
  const all = modules.flatMap(m => m.theorems); const thusProven = proven('Thus.thus');
  const launchText = read(dir, 'Thus/Launch.lean'); const promises = leanPromises(launchText).map(p => ({ ...p, proven: thusProven }));
  const chainProven = thusProven && proven('Thus.thus_onchain'); const chainPromises = leanPromises(launchText, 'ChainPromises').map(p => ({ ...p, proven: chainProven }));
  return {
    /* `official` is the Lean this one is built from, when it is a THUS Lean. `library.inToolchain` says the toolchain carries these very
       files built in, so a certificate is checked by the toolchain alone: only then may a page print that one command. */
    checked: current ? { lean: man.lean, toolchain: man.toolchain, at: man.checkedAt, official: officialOf(man.toolchain)?.toolchain ?? null, library: libraryOf(man) } : null,
    problem: !man ? 'Lean has not checked these files yet' : man.problem ? man.problem : stale.length ? `changed since Lean checked it: ${stale.join(', ')}` : null,
    allowedAxioms: ALLOWED_AXIOMS, kernel: usable ? (man.kernel || {}) : {},
    counts: { files: Object.keys(sources).length, theorems: all.length, proven: all.filter(t => t.proven).length, promises: promises.length, promisesProven: promises.filter(p => p.proven).length, chainPromises: chainPromises.length, chainPromisesProven: chainPromises.filter(p => p.proven).length },
    modules, promises, chainPromises,
  };
}

let cache = null;
/** The same, kept until a source or the manifest changes on disk. */
export function proofsViewCached({ dir = LEAN_DIR } = {}) {
  const stamp = [...leanFiles(dir), 'manifest.json'].map(f => { try { return fs.statSync(path.join(dir, f)).mtimeMs; } catch { return 0; } }).join(',');
  if (!cache || cache.stamp !== stamp || cache.dir !== dir) cache = { stamp, dir, view: proofsView({ dir }) };
  return cache.view;
}

/** One source file, for the page that shows it: only a file of the list, never a path of the caller's making. */
export function proofSource(file, { dir = LEAN_DIR } = {}) {
  if (!leanFiles(dir).includes(file)) return null;
  const text = read(dir, file); const man = readManifest(dir);
  return { file, text, sha256: sha256(text), checked: Boolean(man && !man.problem && man.sources[file] === sha256(text)) };
}
