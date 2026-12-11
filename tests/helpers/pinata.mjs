// Pinata as the tests need it: a function in place of the network. A file is one id and one content id, the same bytes twice are the
// same file again (`is_duplicate`), and a file that was deleted is gone. `state.down` makes it answer 500 to a deletion.
import { createHash } from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function pinata() {
  const kept = new Map(); const calls = []; const state = { down: false }; let n = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url); const auth = init.headers?.authorization;
    if (init.method === 'POST' && u === 'https://uploads.pinata.cloud/v3/files') {
      const bytes = Buffer.from(await init.body.get('file').arrayBuffer()); const cid = `bafkrei${sha(bytes).slice(0, 52)}`;
      let id = [...kept].find(([, f]) => f.cid === cid)?.[0]; const again = Boolean(id);
      if (!id) { id = `0191${String(++n).padStart(4, '0')}-6d4c-7456-870d-${sha(bytes).slice(0, 12)}`; kept.set(id, { cid, at: new Date().toISOString() }); }
      calls.push({ method: 'POST', id, cid, auth, network: init.body.get('network') });
      return Response.json({ data: { id, cid, created_at: kept.get(id).at, is_duplicate: again } });
    }
    const gone = u.match(/^https:\/\/api\.pinata\.cloud\/v3\/files\/public\/([0-9a-z-]+)$/);
    if (init.method === 'DELETE' && gone) { calls.push({ method: 'DELETE', id: gone[1], auth }); if (state.down) return new Response('{}', { status: 500 }); return Response.json({ data: null }, { status: kept.delete(gone[1]) ? 200 : 404 }); }
    return new Response('not found', { status: 404 });
  };
  const count = method => calls.filter(c => c.method === method).length;
  return { fetchImpl, kept, calls, state, count };
}
