import { Link, Route, Routes, useLocation } from 'react-router-dom'
import { ConfigProvider, WalletProvider } from './lib/app'
import { Shell } from './components/Shell'
import { Dots } from './components/Dots'
import { About } from './pages/About'
import { Launch } from './pages/Launch'
import { Markets } from './pages/Markets'
import { Coin } from './pages/Coin'
import { Proofs, Source } from './pages/Proofs'
import { Docs } from './pages/Docs'
import { Fees } from './pages/Fees'
import { Engine } from './pages/Engine'
import { Guard } from './pages/Guard'
import { EvidenceExplorer } from './pages/EvidenceExplorer'
import { Farm } from './pages/Farm'
import { DexLab } from './pages/DexLab'

function NotFound() {
  return <div className="panel stack"><h1 className="h1">Nothing is stated here.</h1><p className="muted">This address is not a page of THUS.</p><div><Link to="/" className="btn btn-primary">Open the markets</Link></div></div>
}

/** What stands in for the site until the server has said how it is set up, and when it does not answer at all. */
function Waiting({ error, retry }: { error: string | null; retry: () => void }) {
  return (
    <div className="app" style={{ alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', gap: 18 }}>
      <Dots size={96} stated proven={error ? 0 : 1} thus={false} label="THUS" />
      {error ? <><p className="h3" role="alert">THUS could not reach its server.</p><p className="muted">{error}</p><button type="button" className="btn btn-primary" onClick={retry}>Try again</button></> : <p className="muted" role="status">Loading…</p>}
    </div>
  )
}

export function App() {
  const { pathname } = useLocation()
  if (pathname === '/farm' || pathname === '/farm/') return <Farm />
  if (pathname === '/evidence' || pathname === '/evidence/') return <EvidenceExplorer />
  if (pathname === '/dex-lab' || pathname === '/dex-lab/') return <DexLab />
  return (
    <ConfigProvider fallback={(error, retry) => <Waiting error={error} retry={retry} />}>
      <WalletProvider>
        <Shell>
          <Routes>
            <Route path="/" element={<Markets />} />
            <Route path="/about" element={<About />} />
            <Route path="/launch" element={<Launch />} />
            <Route path="/coins" element={<Markets />} />
            <Route path="/coin/:id" element={<Coin />} />
            <Route path="/proofs" element={<Proofs />} />
            <Route path="/engine" element={<Engine />} />
            <Route path="/guard" element={<Guard />} />
            <Route path="/proofs/source/*" element={<Source />} />
            <Route path="/fees" element={<Fees />} />
            <Route path="/docs" element={<Docs />} />
            <Route path="/docs/:slug" element={<Docs />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Shell>
      </WalletProvider>
    </ConfigProvider>
  )
}
