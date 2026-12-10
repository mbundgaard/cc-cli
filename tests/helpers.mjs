import { mkdtemp, rm, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { StateStore } from '../dist/state.js';
// Synthetic: Base64 of <short name>.<UUID>, like Oracle's; the short name is test-enterprise.
export const clientId = Buffer.from('test-enterprise.00000000-0000-4000-8000-000000000002').toString('base64');
export const tokens = () => ({ idToken: 'synthetic-id', refreshToken: 'synthetic-refresh', codeVerifier: 'a'.repeat(43), obtainedAt: new Date().toISOString(), expiresIn: 3600 });
export async function setup(t, handler = (_, res) => { res.writeHead(500); res.end(); }) {
  const directory = await mkdtemp(path.join(tmpdir(), 'cc-tests-'));
  const errors = [], calls = [];
  const server = http.createServer((req, res) => {
    calls.push(req.url);
    Promise.resolve().then(() => handler(req, res)).catch(error => { errors.push(error); res.writeHead(500); res.end(); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); if (errors.length) throw errors[0]; });
  const url = `http://127.0.0.1:${server.address().port}`;
  const store = new StateStore(directory);
  await store.save({ schemaVersion: 1, product: 'cc', auth: { authUrl: url, apiUrl: url, clientId, orgName: 'test-enterprise', username: 'Synthetic_User' } });
  const run = (args, input = '') => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['tests/cli-runner.mjs', directory, ...args]);
    child.stdin.end(input);
    const out = [], err = [];
    child.stdout.on('data', b => out.push(b)); child.stderr.on('data', b => err.push(b));
    child.on('error', reject); child.on('close', code => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
  });
  return { directory, store, url, calls, run };
}
// Explicit assertion of the new public file-first read contract, not stdout rewriting.
export async function responseText(result) {
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.delivery, 'file');
  assert.ok(path.isAbsolute(receipt.path));
  return readFile(receipt.path, 'utf8');
}
export async function form(req) {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  return new URLSearchParams(Buffer.concat(chunks).toString());
}
