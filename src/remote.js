// Talking to an online qzec mint server over HTTPS.
export function normalizeMintUrl(u) {
  let s = String(u || '').trim();
  if (!s) throw new Error('Enter the mint address');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const url = new URL(s);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('The mint must use https://');
  return (url.origin + url.pathname).replace(/\/+$/, '').replace(/\/api$/, '');
}

export async function api(base, path, body, { timeoutMs = 20000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch(base + path, body === undefined ? { signal: ctl.signal } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'The mint did not answer in time. Check your connection and try again.' : 'Could not reach the mint. Are you online?');
  } finally {
    clearTimeout(timer);
  }
  let j = null;
  try {
    j = await r.json();
  } catch {
    /* not JSON */
  }
  if (!r.ok) throw new Error(j?.error || `Mint error (${r.status})`);
  return j;
}

export async function fetchMintInfo(base) {
  const info = await api(base, '/api/info');
  if (info?.type !== 'mint' || !info.keys) throw new Error('That address is not a qzec mint');
  return info;
}
