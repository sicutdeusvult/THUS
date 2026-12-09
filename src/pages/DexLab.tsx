import { useState } from 'react'
import { Link } from 'react-router-dom'
import { quoteSwap, quoteRedemption } from '../lib/dex-lab.mjs'

type Values = { x:string; y:string; gross:string; bps:string; minOut:string; shares:string; total:string }
const initial: Values = {x:'1000',y:'2000',gross:'100',bps:'30',minOut:'0',shares:'3',total:'10'}
const units = (s:string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
function NumberField({ name,label,value,onChange }: { name:keyof Values; label:string; value:string; onChange:(s:string)=>void }) {
  return <label className="dex-field" htmlFor={`dex-${name}`}><span>{label}</span><input id={`dex-${name}`} className="mono" type="text" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={20} value={value} onChange={e=>onChange(e.target.value)}/></label>
}
export function DexLab() {
  const [mode,setMode]=useState<'swap'|'redeem'>('swap')
  const [values,setValues]=useState<Values>(initial)
  const [submitted,setSubmitted]=useState(false)
  const update=(key:keyof Values,value:string)=>{setValues(v=>({...v,[key]:value}));setSubmitted(false)}
  let error=''
  let rows: [string,string][]=[]
  let check=''
  if(submitted)try{
    if(mode==='swap'){
      const q=quoteSwap(values.x,values.y,values.gross,values.bps,values.minOut)
      if(!q.ok)error='No admissible swap. Check positive reserves and input, fee bounds, u64 limits, nonzero output and minimum output.'
      else{
        rows=[['Output units',q.output],['Input fee retained',q.fee],['Effective input',q.net],['New reserve X',q.reserveX],['New reserve Y',q.reserveY],['Product before',q.kBefore],['Product after',q.kAfter]]
        const reverse=quoteSwap(q.reserveY,q.reserveX,q.output,values.bps,'0')
        check=BigInt(q.kAfter)>=BigInt(q.kBefore)?'Reserve product did not decrease.':'Reserve product check failed.'
        if(reverse.ok)check+=BigInt(reverse.output)<=BigInt(values.gross)?` Immediate reverse swap returns ${units(reverse.output)} input units, no more than supplied.`:' Round-trip check failed.'
        else check+=' Immediate reverse quote is not admissible.'
      }
    }else{
      const r=quoteRedemption(values.x,values.y,values.shares,values.total)
      if(!r.ok)error='Choose a positive number of shares not exceeding total shares.'
      else{rows=[['Redeem X units',r.amountX],['Redeem Y units',r.amountY],['Remaining reserve X',r.reserveX],['Remaining reserve Y',r.reserveY],['Remaining shares',r.remainingShares]];check='Proportional arithmetic only. Ownership, actual withdrawals and LP issuance are not checked.'}
    }
  }catch(e){error=e instanceof Error?e.message:'Invalid integer input.'}
  const fields: [keyof Values,string][] = mode==='swap'?[['x','Input reserve (X)'],['y','Output reserve (Y)'],['gross','Gross input'],['bps','Fee in basis points'],['minOut','Minimum output']]:[['x','Reserve X'],['y','Reserve Y'],['shares','Shares to redeem'],['total','Total shares']]
  return <main className="local-evidence dex-lab">
    <header className="engine-hero"><div className="stack"><span className="engine-kicker">THUS / OFFLINE RESEARCH</span><h1 className="h1">DEX Lab.</h1><p className="lead">Explore integer swap and liquidity accounting before any real protocol is deployed.</p></div><Link className="btn btn-ghost" to="/engine">Back to Lean Engine</Link></header>
    <p className="engine-alert">Hypothetical constant-product pool. Not a live quote, market price, investment return, or Meteora trade. No wallet, transactions or custody.</p>
    <section className="panel stack">
      <div className="engine-actions"><button type="button" className={`btn ${mode==='swap'?'btn-primary':'btn-ghost'}`} aria-pressed={mode==='swap'} onClick={()=>{setMode('swap');setSubmitted(false)}}>Exact-input swap</button><button type="button" className={`btn ${mode==='redeem'?'btn-primary':'btn-ghost'}`} aria-pressed={mode==='redeem'} onClick={()=>{setMode('redeem');setSubmitted(false)}}>Proportional redemption</button></div>
      <form className="stack local-form" onSubmit={e=>{e.preventDefault();setSubmitted(true)}}>
        <div className="dex-input-grid">{fields.map(([name,label])=><NumberField key={name} name={name} label={label} value={values[name]} onChange={s=>update(name,s)}/>)}</div>
        <p className="muted small">Whole raw token units, up to u64. 100 basis points = 1%. Fees round up; output rounds down. No token decimals or floating-point approximations are assumed.</p>
        <div className="engine-actions"><button className="btn btn-primary" type="submit">Calculate locally</button><button type="button" className="btn btn-ghost" onClick={()=>{setValues(initial);setSubmitted(false)}}>Reset example</button></div>
      </form>
    </section>
    {submitted&&<section className="panel stack" aria-label="DEX calculation result" aria-live="polite">
      <h2 className="h2">Model result.</h2>{error?<p role="alert" className="engine-alert">{error}</p>:<><div className="dex-results">{rows.map(([name,value])=><article key={name}><span className="muted small">{name}</span><strong className="mono" data-dex-value={name}>{units(value)}</strong></article>)}</div><p className="muted">{check}</p></>}
    </section>}
    <section className="panel stack"><h2 className="h3">What the model covers.</h2><p className="muted">The Lean reference states fee bounds and rounding, output bounds, nondecreasing reserve product, a same-pool immediate round trip without intervening activity, and proportional redemption arithmetic. Browser calculations are a separate BigInt implementation tested against that reference; they do not execute Lean proofs.</p><p className="muted small">No LP issuance, arbitrary swaps, token permissions, account transfer execution, actual program bytecode, slippage beyond the selected minimum, or market risk is verified here. Never use these hypothetical values as live trading instructions.</p></section>
  </main>
}
