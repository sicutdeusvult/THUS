// The docs are written in a small part of Markdown, and this turns that part into the page: headings, paragraphs, lists, quotes, tables
// and code. Anything else in a file is shown as the text it is.
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { LeanCode } from '../components/LeanCode'

function inline(text: string, keyBase = ''): ReactNode[] {
  const out: ReactNode[] = []; const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g; let last = 0; let m: RegExpExecArray | null; let k = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index)); const key = `${keyBase}${k++}`
    if (m[1] !== undefined) out.push(<code className="inline" key={key}>{m[1]}</code>)
    else if (m[2] !== undefined) out.push(<strong key={key}>{m[2]}</strong>)
    else if (m[4].startsWith('/')) out.push(<Link key={key} to={m[4]}>{m[3]}</Link>)
    else out.push(<a key={key} href={m[4]} target="_blank" rel="noreferrer">{m[3]}</a>)
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last)); return out
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())

export function Markdown({ source }: { source: string }) {
  const lines = source.replace(/\r/g, '').split('\n'); const blocks: ReactNode[] = []; let i = 0; const key = () => `b${blocks.length}`
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const fence = line.match(/^```(\w*)\s*$/)
    if (fence) { const body: string[] = []; i++; while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]); i++; const code = body.join('\n')
      blocks.push(fence[1] === 'lean' ? <LeanCode key={key()} code={code} /> : <div className="code" key={key()}><pre tabIndex={0}><code>{code}</code></pre></div>); continue }
    const h = line.match(/^(#{1,3})\s+(.*)$/)
    if (h) { const Tag = (`h${h[1].length}`) as 'h1' | 'h2' | 'h3'; blocks.push(<Tag key={key()}>{inline(h[2])}</Tag>); i++; continue }
    if (/^>\s?/.test(line)) { const body: string[] = []; while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, '')); blocks.push(<blockquote key={key()}><p>{inline(body.join(' '))}</p></blockquote>); continue }
    if (/^\|/.test(line) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const head = cells(line); i += 2; const rows: string[][] = []; while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]))
      blocks.push(<div className="table-scroll" key={key()}><table><thead><tr>{head.map((c, j) => <th key={j} scope="col">{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r, j) => <tr key={j}>{r.map((c, n) => <td key={n}>{inline(c)}</td>)}</tr>)}</tbody></table></div>); continue
    }
    const bullet = /^-\s+/, numbered = /^\d+\.\s+/
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line); const mark = ordered ? numbered : bullet; const items: string[] = []
      while (i < lines.length && mark.test(lines[i])) { let item = lines[i++].replace(mark, ''); while (i < lines.length && /^\s{2,}\S/.test(lines[i])) item += ' ' + lines[i++].trim(); items.push(item) }
      const List = ordered ? 'ol' : 'ul'; blocks.push(<List key={key()}>{items.map((it, j) => <li key={j}>{inline(it)}</li>)}</List>); continue
    }
    const para: string[] = []; while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|>\s?|\||-\s|\d+\.\s)/.test(lines[i])) para.push(lines[i++])
    blocks.push(<p key={key()}>{inline(para.join(' '))}</p>)
  }
  return <Fragment>{blocks}</Fragment>
}
