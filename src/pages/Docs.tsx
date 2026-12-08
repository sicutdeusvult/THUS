import { NavLink, Navigate, useParams } from 'react-router-dom'
import { Markdown } from '../lib/md'
import start from '../../docs/start.md?raw'
import launch from '../../docs/launch.md?raw'
import modules from '../../docs/modules.md?raw'
import proven from '../../docs/proven.md?raw'
import tested from '../../docs/tested.md?raw'
import kernel from '../../docs/kernel.md?raw'
import verify from '../../docs/verify.md?raw'
import cli from '../../docs/cli.md?raw'
import preview from '../../docs/preview.md?raw'
import chain from '../../docs/chain.md?raw'
import markets from '../../docs/markets.md?raw'
import deploy from '../../docs/deploy.md?raw'

export const DOCS = [
  { slug: 'start', title: 'Start here', source: start },
  { slug: 'launch', title: 'Write a launch', source: launch },
  { slug: 'modules', title: 'The modules', source: modules },
  { slug: 'chain', title: 'On chain', source: chain },
  { slug: 'markets', title: 'The markets', source: markets },
  { slug: 'proven', title: 'What counts as proven', source: proven },
  { slug: 'tested', title: 'What is tested', source: tested },
  { slug: 'kernel', title: 'The kernel', source: kernel },
  { slug: 'verify', title: 'Check it yourself', source: verify },
  { slug: 'cli', title: 'Command line', source: cli },
  { slug: 'preview', title: 'Preview', source: preview },
  { slug: 'deploy', title: 'Deploy', source: deploy },
]

export function Docs() {
  const { slug } = useParams(); const doc = DOCS.find(d => d.slug === slug)
  if (!doc) return <Navigate to="/docs/start" replace />
  const at = DOCS.indexOf(doc); const next = DOCS[at + 1]
  return (
    <div className="docs">
      <nav className="docs-nav" aria-label="Docs">{DOCS.map(d => <NavLink key={d.slug} to={`/docs/${d.slug}`}>{d.title}</NavLink>)}</nav>
      <article className="prose">
        <Markdown source={doc.source} />
        {next && <p style={{ marginTop: 10 }}><NavLink to={`/docs/${next.slug}`} className="btn btn-ghost">Next: {next.title}</NavLink></p>}
      </article>
    </div>
  )
}
