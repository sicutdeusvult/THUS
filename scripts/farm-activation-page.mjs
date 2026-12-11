// The page farm-activation-sign.mjs serves on the loopback address. It holds no logic about the
// transaction: it finds the wallet, shows what the local helper checked, hands the prepared bytes to the
// wallet and returns what the wallet signed. No library, no network address but its own origin.
const HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>THUS Farm V2 · fund the reward reserve</title>
<style nonce="__NONCE__">
  :root { color-scheme: light dark; --line: #8884; --ok: #1a7f37; --bad: #b42318; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 44rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
  h2 { font-size: 1.05rem; margin: 0 0 .5rem; }
  section { border: 1px solid var(--line); border-radius: 8px; padding: 1rem; margin: 1rem 0; }
  section[hidden] { display: none; }
  button { font: inherit; padding: .5rem .9rem; border-radius: 6px; border: 1px solid var(--line); cursor: pointer; margin: .25rem .5rem .25rem 0; }
  button[disabled] { opacity: .5; cursor: not-allowed; }
  dl { display: grid; grid-template-columns: minmax(10rem, max-content) 1fr; gap: .25rem 1rem; margin: .5rem 0; }
  dt { opacity: .75; } dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  code { font-family: ui-monospace, monospace; font-size: .9em; }
  .warn { border-left: 4px solid var(--bad); padding: .5rem .75rem; margin: .75rem 0; }
  .ok { color: var(--ok); } .bad { color: var(--bad); }
  label { display: block; margin: .75rem 0; }
  #message { min-height: 1.5rem; white-space: pre-wrap; overflow-wrap: anywhere; }
  small { opacity: .75; }
</style>
</head>
<body>
<h1>THUS Farm V2 · fund the reward reserve</h1>
<p><small>This page runs on your own computer. It never asks for a seed phrase or a private key. Only your wallet signs.</small></p>

<section id="step-wallet">
  <h2>1. Connect the wallet that holds the 60,000,000 THUS</h2>
  <div id="wallets"><small>Looking for wallets in this browser…</small></div>
  <p id="account"></p>
</section>

<section id="step-check" hidden>
  <h2>2. Check</h2>
  <p><small>Read-only. Nothing is signed or sent.</small></p>
  <button id="check">Run the checks</button>
  <dl id="quote"></dl>
</section>

<section id="step-sign" hidden>
  <h2>3. Sign and send</h2>
  <div class="warn">
    This moves exactly <strong>60,000,000 THUS</strong> from your wallet into the Farm reward vault and
    starts the 365-day campaign <strong>immediately</strong>. It cannot be undone or withdrawn by anyone.
    Unused rewards return to the treasury only after the campaign ends and every position is closed.
  </div>
  <label><input type="checkbox" id="understood"> I understand this cannot be undone and I want to start the campaign now.</label>
  <button id="sign" disabled>Prepare, sign in wallet and send</button>
  <p><small>After you press the button the wallet opens. Approve within about 40 seconds, or the transaction expires unsent.</small></p>
</section>

<section id="step-result" hidden>
  <h2>Result</h2>
  <dl id="result"></dl>
</section>

<p id="message" role="status" aria-live="polite"></p>

<script nonce="__NONCE__">
(function () {
  'use strict';
  var TOKEN = '__TOKEN__', CHAIN = 'solana:mainnet';
  var wallets = [], held = null, busy = false, done = false;
  var $ = function (id) { return document.getElementById(id); };
  var say = function (text, kind) { var m = $('message'); m.textContent = text || ''; m.className = kind || ''; };
  var thus = function (raw) {
    var n = BigInt(raw), unit = 1000000n, frac = (n % unit).toString().padStart(6, '0').replace(/0+$/, '');
    return (n / unit).toLocaleString('en-US') + (frac ? '.' + frac : '') + ' THUS';
  };
  var sol = function (lamports) { return (Number(lamports) / 1e9).toFixed(6) + ' SOL'; };
  var utc = function (unix) { return new Date(unix * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC'); };
  var toBytes = function (base64) { return Uint8Array.from(atob(base64), function (c) { return c.charCodeAt(0); }); };
  var toBase64 = function (bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); };
  var rows = function (target, list) {
    var dl = $(target); dl.textContent = '';
    list.forEach(function (row) {
      var dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = row[0]; if (row[2]) dd.className = row[2];
      if (String(row[1]).indexOf('https://explorer.solana.com/tx/') === 0) {
        var a = document.createElement('a'); a.href = row[1]; a.textContent = row[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; dd.appendChild(a);
      } else dd.textContent = row[1];
      dl.appendChild(dt); dl.appendChild(dd);
    });
  };
  var lock = function (on) { busy = on; $('check').disabled = on; $('sign').disabled = on || done || !$('understood').checked; };

  async function call(task, body) {
    var r = await fetch('/api/' + task, { method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Thus-Activation': TOKEN }, body: JSON.stringify(body) });
    var data = await r.json();
    if (!r.ok) throw new Error(data && data.error ? data.error : 'The local helper answered ' + r.status);
    return data;
  }

  // Wallet Standard: the page announces itself, wallets register themselves.
  var usable = function (w) {
    return w && Array.isArray(w.chains) && w.chains.some(function (c) { return String(c).indexOf('solana:') === 0; }) && w.features &&
      w.features['standard:connect'] && typeof w.features['standard:connect'].connect === 'function' &&
      w.features['solana:signTransaction'] && typeof w.features['solana:signTransaction'].signTransaction === 'function';
  };
  function listWallets() {
    var box = $('wallets'); box.textContent = '';
    var found = wallets.filter(usable);
    if (!found.length) { var s = document.createElement('small'); s.textContent = 'No Solana wallet found in this browser. Open this page in the browser profile where the wallet extension is installed.'; box.appendChild(s); return; }
    found.forEach(function (w) {
      var b = document.createElement('button'); b.textContent = 'Connect ' + w.name;
      b.addEventListener('click', function () { connect(w); });
      box.appendChild(b);
    });
  }
  var api = Object.freeze({ register: function () {
    for (var i = 0; i < arguments.length; i++) if (wallets.indexOf(arguments[i]) < 0) wallets.push(arguments[i]);
    if (!held) listWallets();
    return function () {};
  } });
  window.addEventListener('wallet-standard:register-wallet', function (event) { try { event.detail(api); } catch (e) { /* a wallet that cannot register is not listed */ } });
  var ready = new Event('wallet-standard:app-ready');
  Object.defineProperty(ready, 'detail', { value: api });
  window.dispatchEvent(ready);
  setTimeout(function () { if (!held) listWallets(); }, 800);

  function reset(text) {
    held = null; $('account').textContent = ''; $('step-check').hidden = true; $('step-sign').hidden = true;
    $('understood').checked = false; rows('quote', []); listWallets(); say(text, 'bad');
  }
  async function connect(w) {
    if (busy || done) return;
    try {
      say('Approve the connection in ' + w.name + '…');
      var r = await w.features['standard:connect'].connect();
      var accounts = r && r.accounts && r.accounts.length ? r.accounts : w.accounts;
      var account = null;
      for (var i = 0; i < accounts.length; i++) if (accounts[i].chains.indexOf(CHAIN) >= 0) { account = accounts[i]; break; }
      if (!account) throw new Error(w.name + ' did not offer a Solana mainnet account. Switch the wallet to mainnet.');
      held = { std: w, account: account };
      var events = w.features['standard:events'];
      if (events && typeof events.on === 'function') events.on('change', function (change) {
        if (!held || held.std !== w || done || !change.accounts) return;
        var still = change.accounts.some(function (a) { return a.address === held.account.address; });
        if (!still) reset('The wallet account changed. Connect again.');
      });
      $('account').textContent = 'Connected: ' + account.address + ' (' + w.name + ')';
      $('wallets').textContent = ''; $('step-check').hidden = false; say('');
    } catch (e) { say(String(e && e.message || e), 'bad'); }
  }

  $('check').addEventListener('click', async function () {
    if (busy || !held) return;
    lock(true); $('step-sign').hidden = true; rows('quote', []); say('Reading finalized accounts…');
    try {
      var q = await call('preflight', { owner: held.account.address });
      rows('quote', [
        ['Sponsor wallet', q.sponsor],
        ['Sponsor THUS account', q.sponsorAta],
        ['THUS held', thus(q.balanceRaw)],
        ['Moves to the reward vault', thus(q.requiredRaw)],
        ['Left in the wallet', thus(q.remainingRaw)],
        ['SOL held', sol(q.balanceLamports)],
        ['SOL needed (rent and fee)', sol(q.minimumLamports)],
        ['Farm program', q.program],
        ['Program bytes', 'match the pinned build ' + q.sha256.slice(0, 16) + '…', 'ok'],
        ['Campaign', 'not started (finalized slot ' + q.slot + ')', 'ok'],
      ]);
      $('step-sign').hidden = false; say('Checks passed. Nothing has been signed or sent.', 'ok');
    } catch (e) { say(String(e && e.message || e), 'bad'); }
    lock(false);
  });
  $('understood').addEventListener('change', function () { $('sign').disabled = busy || done || !$('understood').checked; });

  function show(r) {
    var list = [['Signature', r.signature]];
    if (r.walletAdded && r.walletAdded.length) list.push(['Added by the wallet', r.walletAdded.join(', ')]);
    if (r.status === 'finalized') {
      list.push(['Status', 'Finalized at slot ' + r.slot, 'ok']);
      list.push(['Campaign start', utc(r.farm.startUnix), 'ok']);
      list.push(['Deposits close', utc(r.farm.startUnix + 365 * 86400)]);
      list.push(['Reward reserve', thus(BigInt(r.farm.totals.freeRaw) + BigInt(r.farm.totals.reservedRaw) + BigInt(r.farm.totals.paidRaw))]);
      list.push(['Explorer', 'https://explorer.solana.com/tx/' + r.signature]);
    } else if (r.status === 'failed') list.push(['Status', 'The network rejected it at slot ' + r.slot + ': ' + r.error + '. Nothing moved.', 'bad']);
    else if (r.status === 'expired') list.push(['Status', 'Never included, and now expired. Nothing moved. You can sign again.', 'bad']);
    else list.push(['Status', r.seen ? 'Seen by the network (' + r.seen + '), waiting for finality…' : 'Sent, waiting for the network…']);
    rows('result', list); $('step-result').hidden = false;
  }
  function follow(id) {
    setTimeout(async function () {
      try {
        var r = await call('receipt', { id: id }); show(r);
        if (r.status === 'finalized') { done = true; lock(false); say('Done. The reserve is funded and the campaign has started. Keep the signature.', 'ok'); return; }
        if (r.status === 'failed' || r.status === 'expired') { lock(false); say('Nothing moved. Run the checks again before another attempt.', 'bad'); return; }
      } catch (e) { say('Still waiting for the receipt (' + String(e && e.message || e).slice(0, 120) + '). Do not sign again.', ''); }
      follow(id);
    }, 2500);
  }

  $('sign').addEventListener('click', async function () {
    if (busy || done || !held || !$('understood').checked) return;
    lock(true); say('Preparing the transaction and simulating it against the network…');
    var sent = false, ticket = null;
    try {
      var owner = held.account.address;
      ticket = await call('prepare', { owner: owner });
      say('Approve the transaction in ' + held.std.name + ' now. It should show 60,000,000 THUS leaving the wallet.');
      var out = await held.std.features['solana:signTransaction'].signTransaction({ account: held.account, transaction: toBytes(ticket.transaction), chain: CHAIN });
      if (!held || held.account.address !== owner) throw new Error('The wallet account changed during approval. Nothing was sent.');
      if (!out || !out[0] || !out[0].signedTransaction) throw new Error('The wallet returned nothing. Nothing was sent.');
      say('Signed. Checking what the wallet returned and sending it once…');
      sent = true;
      var r = await call('submit', { id: ticket.id, signed: toBase64(out[0].signedTransaction) });
      show(r);
      if (r.status === 'finalized') { done = true; lock(false); say('Done. The reserve is funded and the campaign has started. Keep the signature.', 'ok'); return; }
      if (r.status === 'failed' || r.status === 'expired') { lock(false); say('Nothing moved. Run the checks again before another attempt.', 'bad'); return; }
      say('Sent. Waiting for the network to finalize it, usually under a minute. Do not sign again.');
      follow(ticket.id);
    } catch (e) {
      var text = String(e && e.message || e);
      var declined = /reject|denied|declin|cancel|abort|closed/i.test(text) || (e && e.code === 4001);
      if (sent && ticket) {
        // The helper may have sent it before this answer was lost. Ask for a receipt before offering anything else.
        try { show(await call('receipt', { id: ticket.id })); say('Sent. Waiting for the network to finalize it. Do not sign again.'); follow(ticket.id); return; }
        catch (unsent) { /* the helper holds no signature: nothing was sent */ }
      }
      say(declined && !sent ? 'You said no in the wallet. Nothing was sent.' : text, 'bad');
      lock(false);
    }
  });
})();
</script>
</body>
</html>
`;

export function page({ token, nonce }) {
  if (!/^[0-9a-f]{48}$/.test(token) || !/^[A-Za-z0-9+/=]{16,64}$/.test(nonce)) throw new Error('Invalid page parameters');
  return HTML.replaceAll('__TOKEN__', token).replaceAll('__NONCE__', nonce);
}
