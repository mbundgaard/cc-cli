import { CliError, Exit } from './output.js';

// Oracle encodes the enterprise short name in an API account's client ID: the client ID
// is Base64 of <short name>.<UUID>. The short name is always read from it, never given
// separately (owner decision, 2026-12-10). Decode only to derive the short name; the
// original client ID is saved and sent to Oracle unchanged. Same rule as StsCli, own copy.
export function organizationFromClientId(clientId: string): string {
  const invalid = () => new CliError(Exit.usage, 'Client ID must be the Base64 encoding of <enterprise short name>.<UUID>, as Oracle issues it; the short name is read from it',
    'Copy the client ID exactly from the Simphony Configuration API account.');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clientId) || clientId.length % 4 === 1 || (clientId.includes('=') && clientId.length % 4 !== 0)) throw invalid();
  const bytes = Buffer.from(clientId, 'base64');
  if (bytes.toString('base64').replace(/=+$/, '') !== clientId.replace(/=+$/, '')) throw invalid();
  let decoded: string;
  try { decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw invalid(); }
  const match = /^([^\s\u0000-\u001f\u007f]+)\.[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.exec(decoded);
  if (!match) throw invalid();
  return match[1]!;
}
// The short name for a saved client ID, or undefined when it cannot be read from it.
export function derivedOrganization(clientId: unknown): string | undefined {
  if (typeof clientId !== 'string' || !clientId) return undefined;
  try { return organizationFromClientId(clientId); } catch { return undefined; }
}
