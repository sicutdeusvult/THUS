// All market views share the same interpretation of the server's movement fields.
// A partial tape can have a useful baseline; its percentage is provisional, not missing.
export function movementView(row) {
  const label = row.since === 'launch' ? 'Since launch' : row.since === 'day' ? '24 h change' : 'Change';
  const change = typeof row.change === 'number' && Number.isFinite(row.change) ? row.change : null;
  const historyIncomplete = Boolean(row.reading || row.partial || row.historyError);
  const approximate = historyIncomplete || Boolean(row.capEstimated || row.stale) || row.since === undefined;
  const detail = historyIncomplete ? 'Partial history' : approximate ? 'Estimated snapshot' : '';
  const unavailable = row.historyError ? 'Retrying…' : row.reading || row.partial ? 'Syncing…' : 'Unavailable';
  return { label, change, approximate, detail, unavailable };
}
