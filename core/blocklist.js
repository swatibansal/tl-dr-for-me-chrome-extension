// Sites the extension never reads. Matching is by hostname: a listed site also covers its
// subdomains, so "chase.com" blocks "secure05.chase.com" but not "notchase.com".

export const DEFAULT_BLOCKED_SITES = [
  // webmail
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.yahoo.com',
  'mail.proton.me',
  'protonmail.com',
  'mail.aol.com',
  'icloud.com',
  // banks and brokerages
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'citibank.com',
  'capitalone.com',
  'americanexpress.com',
  'usbank.com',
  'fidelity.com',
  'schwab.com',
  'vanguard.com',
  'robinhood.com',
  'coinbase.com',
  // payments
  'paypal.com',
  'venmo.com',
  // password managers and health portals
  '1password.com',
  'lastpass.com',
  'bitwarden.com',
  'mychart.com',
];

/** Turn what a user typed (a URL, a host, a host with a path) into a bare lowercase hostname. */
export function normalizeSite(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = `http://${s}`;
  let host;
  try {
    host = new URL(s).hostname;
  } catch {
    return '';
  }
  host = host.replace(/^www\./, '');
  return /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(host) ? host : '';
}

/** True when the URL's hostname is one of `sites` or a subdomain of one. */
export function isBlocked(url, sites) {
  let host;
  try {
    const u = new URL(String(url || ''));
    if (!/^https?:$/.test(u.protocol)) return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return (sites || []).some((site) => host === site || host.endsWith(`.${site}`));
}
