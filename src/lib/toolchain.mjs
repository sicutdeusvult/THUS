// What the name of a Lean toolchain says, and the lines a visitor is given to check a certificate with it.
//
// Plain JavaScript, so the server, the site and the tests read one file. A name that is not `owner/repo:vX` gives null, and the lines for a
// terminal are only made of parts that were looked at: they are pasted into a shell.

/** A Lean version line down to its number: "Lean (version 4.36.0-thus.1, x86_64…)" is "4.36.0-thus.1", and the official "4.36.0" stays "4.36.0". */
export const leanVersion = line => { const s = String(line ?? ''); return s.match(/version ([0-9][0-9A-Za-z.+-]*)/)?.[1] ?? s; };

/** A toolchain's name, read: where it lives, the page of its release, and `official`, the Lean it is built from when it is a THUS Lean
 *  (`sicutdeusvult/thus-lean:v4.36.0-thus.1` is built from the official 4.36.0). Null when the name is not `owner/repo:vX` in the letters
 *  elan itself takes for a toolchain on GitHub: letters, digits, `-` and `_` in the owner and the repository, and `.` as well in the release. */
export function toolchainOf(name) {
  const m = String(name ?? '').trim().match(/^([A-Za-z0-9_-]+\/[A-Za-z0-9_-]+):(v[0-9][A-Za-z0-9.-]*)$/); if (!m) return null;
  const [, origin, release] = m; const thus = release.match(/^v(\d+\.\d+\.\d+)-thus\.\d+$/);
  return { name: `${origin}:${release}`, origin, release, repo: `https://github.com/${origin}`, page: `https://github.com/${origin}/releases/tag/${release}`, official: thus ? thus[1] : null };
}

/** The official Lean a THUS Lean is built from, as a toolchain of its own: `{ version: '4.36.0', toolchain: 'leanprover/lean4:v4.36.0' }`. Null for any other. */
export function officialOf(name) { const t = toolchainOf(name); return t?.official ? { version: t.official, toolchain: `leanprover/lean4:v${t.official}` } : null; }

/** A Lean by its number, called what it is: "4.36.0-thus.1" is "THUS Lean 4.36.0-thus.1", and "4.36.0" is "Lean 4.36.0". */
export const leanLabel = version => { const v = String(version ?? ''); return /-thus\.\d+$/.test(v) ? `THUS Lean ${v}` : `Lean ${v}`; };
/** What to call the Lean that checked the files, from the line it printed about itself. */
export const leanName = checked => leanLabel(leanVersion(checked?.lean));

/** The file a coin's certificate is saved as: its ticker, when that is the plain capitals and digits the kernel asks of a ticker. */
export const certificateFile = ticker => (/^[A-Z0-9]{2,10}$/.test(String(ticker ?? '')) ? `${ticker}.lean` : 'certificate.lean');

/** The two lines that check one coin's certificate with a THUS Lean and nothing else: save the file from this site, hand it to `thus check`.
 *  elan fetches the toolchain the first time it is named. Null unless the toolchain is a THUS Lean, the site's address is a plain origin and
 *  the coin's id is plain: then the old way is shown instead, next to the sources. */
export function checkLines({ toolchain, origin, id, ticker, sha256 = '' }) {
  const t = toolchainOf(toolchain); const file = certificateFile(ticker);
  if (!t?.official || !/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(String(origin ?? '')) || !/^[A-Za-z0-9-]{3,44}$/.test(String(id ?? ''))) return null;
  /* `same` is there when the coin's metadata carries the certificate's SHA-256: it says whether the file that was saved is that text */
  const same = /^[0-9a-f]{64}$/.test(String(sha256)) ? `echo "${sha256}  ${file}" | sha256sum -c` : '';
  return { file, save: `curl -fsSL ${origin}/api/coins/${id}/certificate.lean -o ${file}`, ...(same ? { same } : {}), check: `elan run --install ${t.name} thus check ${file}` };
}
