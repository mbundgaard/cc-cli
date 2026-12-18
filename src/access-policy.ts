import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { StateStore, activeState, baseUrl } from './state.js';
import { WriteStateStore, withFileLock, writeIdentity, digest, positiveId, type WriteIdentity } from './write-state.js';
import { CliError, Exit } from './output.js';

export interface AccessPolicy extends WriteIdentity {
  level: 0 | 1 | 2; revision: string; hierUnitId?: number;
}
interface Settings { schemaVersion: 1; product: 'cc-access'; policies: Record<string, AccessPolicy> }
function invalid(): never { throw new CliError(Exit.state, 'Invalid CC access settings; no mutation permitted'); }
export class AccessStore {
  readonly file: string;
  constructor(readonly directory: string) { this.file = path.join(directory, 'access.json'); }
  private async settings(): Promise<Settings> {
    let data: unknown;
    try { data = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {schemaVersion: 1, product: 'cc-access', policies: {}}; return invalid(); }
    const settings = data as Settings;
    if (!settings || settings.schemaVersion !== 1 || settings.product !== 'cc-access' || !settings.policies || typeof settings.policies !== 'object' || Array.isArray(settings.policies) || Object.keys(settings).some(key => !['schemaVersion','product','policies'].includes(key))) return invalid();
    for (const [key, policy] of Object.entries(settings.policies)) {
      if (!policy || ![0,1,2].includes(policy.level) || typeof policy.revision !== 'string' || !policy.revision ||
          typeof policy.company !== 'string' || !policy.company || typeof policy.apiUrl !== 'string' || !policy.apiUrl ||
          typeof policy.authDigest !== 'string' || !/^[a-f0-9]{64}$/.test(policy.authDigest) || key !== policy.company ||
          Object.keys(policy).some(key => !['company','apiUrl','authDigest','level','revision','hierUnitId'].includes(key))) return invalid();
      try { if (baseUrl(policy.apiUrl) !== policy.apiUrl) return invalid(); } catch { return invalid(); }
      if (policy.level === 1) { try { positiveId(policy.hierUnitId, 'Access hierarchy ID'); } catch { return invalid(); } }
      else if (Object.hasOwn(policy, 'hierUnitId')) return invalid();
    }
    return settings;
  }
  async load(identity: WriteIdentity): Promise<AccessPolicy> {
    const policy = (await this.settings()).policies[identity.company];
    if (!policy || digest({company: policy.company, apiUrl: policy.apiUrl, authDigest: policy.authDigest}) !== digest(identity)) return {...identity, level: 0, revision: 'default-read-only'};
    return policy;
  }
  async configure(store: StateStore, level: number, hierUnitId: number | undefined, confirmCompany: string): Promise<AccessPolicy> {
    if (![0,1,2].includes(level) || (level !== 1 && hierUnitId !== undefined)) throw new CliError(Exit.usage, 'Use level 0, 1 or 2; only level 1 requires --hier-unit-id');
    if (level === 1) positiveId(hierUnitId, '--hier-unit-id');
    const writes = new WriteStateStore(this.directory);
    return withFileLock(writes.lock, () => withFileLock(`${store.file}.lock`, async () => {
      const identity = writeIdentity(activeState(await store.loadCompanies()));
      if (confirmCompany !== identity.company) throw new CliError(Exit.usage, 'Explicit company confirmation must match the selected company');
      const settings = await this.settings();
      const policy: AccessPolicy = {...identity, level: level as 0 | 1 | 2, revision: randomUUID(), ...(level === 1 ? {hierUnitId} : {})};
      settings.policies[identity.company] = policy;
      await writes.persist(this.file, settings);
      return policy;
    }));
  }
}
export function requireAccess(policy: AccessPolicy, hierarchyId: unknown): void {
  positiveId(hierarchyId, 'Mutation target hierarchy ID');
  if (policy.level === 0 || (policy.level === 1 && policy.hierUnitId !== hierarchyId)) throw new CliError(Exit.usage, 'Mutation blocked by current access level/hierarchy restriction');
}
