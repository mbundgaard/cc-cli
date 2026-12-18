import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Writable} from 'node:stream';
import {setup} from './helpers.mjs';
import {AccessStore} from '../dist/access-policy.js';
import {writeIdentity} from '../dist/write-state.js';
import {activeState, companyKey} from '../dist/state.js';
import {mutationOperations, issueConfigurationWritePermit, configurationRequestInto} from '../dist/configuration-policy.js';
const sink = () => new Writable({write(_chunk, _encoding, done) {done();}});
const identity = async s => writeIdentity(activeState(await s.store.loadCompanies()));
const request = (s, op, id = 71) => ({method: op.method, url: s.url + op.path, body: JSON.stringify({hierUnitId: id, objectNum: 3})});
async function configured(t, level, id) {
  const s = await setup(t, (_req,res) => res.end('{}'));
  const access = new AccessStore(s.directory), who = await identity(s);
  const policy = await access.configure(s.store, level, id, who.company);
  return {...s, access, policy, who};
}
for (const op of mutationOperations) {
  for (const [name, level, configuredId, target, allowed] of [
    ['default read-only', undefined, undefined, 71, false],
    ['explicit read-only', 0, undefined, 71, false],
    ['exact hierarchy', 1, 71, 71, true],
    ['different hierarchy (including descendants)', 1, 70, 71, false],
    ['full-write first hierarchy', 2, undefined, 71, true],
    ['full-write unrelated hierarchy', 2, undefined, 812, true],
  ]) test(`${op.id}: ${name} enforced centrally`, async t => {
    const s = await setup(t, (_req,res) => res.end('{}')), access = new AccessStore(s.directory), who = await identity(s);
    const policy = level === undefined ? await access.load(who) : await access.configure(s.store, level, configuredId, who.company);
    const input = request(s,op,target), context = {store:s.store,policy,hierUnitId:target,objectNum:3};
    await assert.rejects(configurationRequestInto(input,sink()),/read-only policy/);
    await assert.rejects(configurationRequestInto(input,sink(),{}),/read-only policy/);
    if (!allowed) await assert.rejects(issueConfigurationWritePermit(input,op.effect,context),/access/);
    else {
      const permit = await issueConfigurationWritePermit(input,op.effect,context);
      await configurationRequestInto(input,sink(),permit);
      await assert.rejects(configurationRequestInto(input,sink(),permit),/read-only policy/);
    }
    assert.equal(s.calls.length,allowed?1:0);
  });
}
test('missing access settings and legacy enabled write scopes grant nothing; show remains offline', async t => {
  const s = await setup(t), access = new AccessStore(s.directory), who = await identity(s);
  await writeFile(path.join(s.directory,'write-scope.json'),JSON.stringify({...who,schemaVersion:1,product:'cc-write-scope',enabled:true,revision:'old',locationNumber:901,locationHierarchyUnitId:70,rvcHierarchyUnitIds:[71]}));
  assert.equal((await access.load(who)).level,0);
  const result = await s.run(['access','show']);assert.equal(result.code,0);assert.equal(JSON.parse(result.stdout).data.level,0);
  assert.equal((await s.run(['write-scope','show'])).code,6);
  assert.equal(s.calls.length,0);
});
test('malformed settings fail closed, including malformed policies for other companies', async t => {
  const s = await configured(t,1,71), original = JSON.parse(await readFile(s.access.file,'utf8'));
  const values = ['{bad',null,{},[],{...original,product:'cc-write-scope'}, {...original,policies:[]},
    ...[{level:3},{level:'1'},{level:1,hierUnitId:null},{level:1,hierUnitId:0},{level:1,hierUnitId:1.5},
      {level:2,hierUnitId:71},{level:0,hierUnitId:71},{revision:''},{authDigest:'bad'},{company:'other'},{extra:true}]
      .map(change=>({...original,policies:{[s.who.company]:{...s.policy,...change}}})),
    {...original,policies:{...original.policies,other:{level:2}}}];
  for (const value of values) {
    await writeFile(s.access.file,typeof value === 'string'?value:JSON.stringify(value));
    await assert.rejects(s.access.load(s.who),/Invalid CC access/);
    await assert.rejects(issueConfigurationWritePermit(request(s,mutationOperations[0]),'update',{store:s.store,policy:s.policy,hierUnitId:71,objectNum:3}));
  }
  assert.equal(s.calls.length,0);
});
test('company switch and account/environment reconfiguration never inherit grants', async t => {
  const s = await configured(t,2), registry = await s.store.loadCompanies(), first = registry.activeCompany;
  const other = structuredClone(registry.companies[first]);other.auth.orgName='Other';const second=companyKey(other.auth);
  await s.store.mutateCompanies(async saved=>{saved.companies[second]=other;saved.activeCompany=second;});
  assert.equal((await s.access.load(await identity(s))).level,0);
  await s.access.configure(s.store,1,99,second);
  await s.store.mutateCompanies(async saved=>{saved.activeCompany=first;});
  assert.equal((await s.access.load(await identity(s))).level,2);
  for (const field of ['username','apiUrl','clientId']) {
    const before=await s.store.loadCompanies();
    await s.store.mutate(async profile=>{profile.auth[field]=field==='apiUrl'?s.url+'/different':profile.auth[field]+'changed';});
    assert.equal((await s.access.load(await identity(s))).level,0);
    await s.store.saveCompanies(before);
  }
  assert.equal(s.calls.length,0);
});
for (const change of ['downgrade','hierarchy','revision','company']) test(`dispatcher rechecks ${change} after permit issuance`, async t => {
  const s=await configured(t,1,71), input=request(s,mutationOperations[0]);
  const permit=await issueConfigurationWritePermit(input,'update',{store:s.store,policy:s.policy,hierUnitId:71,objectNum:3});
  if(change==='company')await s.store.mutate(async profile=>{profile.auth.username='Other';});
  else await s.access.configure(s.store,change==='downgrade'?0:1,change==='downgrade'?undefined:change==='hierarchy'?72:71,s.who.company);
  await assert.rejects(configurationRequestInto(input,sink(),permit));assert.equal(s.calls.length,0);
});
for (const body of ['{}','[]','null','{bad','{"hierUnitId":72,"objectNum":3}','{"hierUnitId":71,"objectNum":4}','{"hierUnitId":71,"objectNum":null}']) test(`central target extraction/consistency rejects ${body}`,async t=>{
  const s=await configured(t,2);
  await assert.rejects(issueConfigurationWritePermit({...request(s,mutationOperations[0]),body},'update',{store:s.store,policy:s.policy,hierUnitId:71,objectNum:3}));
  assert.equal(s.calls.length,0);
});
test('access set requires exact confirmation and valid level/hierarchy combinations; original locks retained',async t=>{
  const s=await configured(t,1,71), before=await readFile(s.access.file,'utf8');
  for(const [level,id] of [[-1,undefined],[3,undefined],[1,undefined],[1,0],[0,71],[2,71]]) await assert.rejects(s.access.configure(s.store,level,id,s.who.company));
  await assert.rejects(s.access.configure(s.store,2,undefined,'other'),/confirmation/);
  assert.equal(await readFile(s.access.file,'utf8'),before);
  await writeFile(path.join(s.directory,'order-device-write.lock'),'');
  await assert.rejects(s.access.configure(s.store,0,undefined,s.who.company),/lock/);
  assert.equal(s.calls.length,0);
});
