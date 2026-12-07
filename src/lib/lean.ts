// Lean, coloured: enough of a tokenizer to tell a keyword, a comment and a literal from the rest. It never changes the text.

const KEYWORDS = new Set(['import', 'open', 'namespace', 'end', 'def', 'theorem', 'structure', 'inductive', 'instance', 'abbrev', 'example', 'where', 'deriving', 'by', 'match', 'with', 'if', 'then', 'else', 'fun', 'let', 'do', 'for', 'in', 'have', 'show', 'exact', 'intro', 'cases', 'induction', 'rw', 'simp', 'omega', 'decide', 'obtain', 'refine', 'constructor', 'unfold', 'first', 'at', 'only', 'pure', 'break', 'mut', 'rfl'])

export interface Tok { t: 'k' | 'c' | 's' | 'p'; v: string }

/** The source as lines of tokens: k a keyword, c a comment, s a string or a number, p everything else. */
export function highlightLean(code: string): Tok[][] {
  const toks: Tok[] = []; let i = 0; const n = code.length
  const push = (t: Tok['t'], v: string) => { const last = toks[toks.length - 1]; if (last && last.t === t && t === 'p') last.v += v; else toks.push({ t, v }) }
  while (i < n) {
    const two = code.slice(i, i + 2)
    if (two === '/-') { let depth = 1, j = i + 2; while (j < n && depth > 0) { const t2 = code.slice(j, j + 2); if (t2 === '/-') { depth++; j += 2 } else if (t2 === '-/') { depth--; j += 2 } else j++ } push('c', code.slice(i, j)); i = j; continue }
    if (two === '--') { let j = i; while (j < n && code[j] !== '\n') j++; push('c', code.slice(i, j)); i = j; continue }
    if (code[i] === '"') { let j = i + 1; while (j < n && code[j] !== '"') j += code[j] === '\\' ? 2 : 1; push('s', code.slice(i, Math.min(n, j + 1))); i = Math.min(n, j + 1); continue }
    const word = /^[#A-Za-z_][A-Za-z0-9_'.!?]*/.exec(code.slice(i, i + 80))
    if (word) { const w = word[0]; push(KEYWORDS.has(w) || /^#(print|eval|check)$/.test(w) ? 'k' : 'p', w); i += w.length; continue }
    const numb = /^\d[\d_]*/.exec(code.slice(i, i + 40))
    if (numb) { push('s', numb[0]); i += numb[0].length; continue }
    push('p', code[i]); i++
  }
  const lines: Tok[][] = [[]]
  for (const tok of toks) { const parts = tok.v.split('\n'); parts.forEach((part, k) => { if (k > 0) lines.push([]); if (part) lines[lines.length - 1].push({ t: tok.t, v: part }) }) }
  return lines
}
