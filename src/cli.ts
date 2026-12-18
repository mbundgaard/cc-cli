import { Command, CommanderError } from 'commander';
import { readFileSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import { StateStore, baseUrl, validateCompanies, tokenSummary, activeState, emptyState, type State } from './state.js';
import { registerCompanies, loginCompany, refreshCompanies } from './companies.js';
import { checkForUpdates } from './updates.js';
import { registerReads, readDefinitions } from './read-commands.js';
import { registerCatalogue } from './catalogue-commands.js';
import { registerWrites, writeDefinitions } from './write-commands.js';
import { registerRecords } from './record-commands.js';
import { CliError, Exit, localResult, reportError } from './output.js';
import { organizationFromClientId } from './identity.js';
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
function network(command: Command): Command {
  return command.option('--quiet', 'Suppress HTTP status diagnostics (not failures)')
    .option('--timeout <seconds>', 'Positive request timeout, at most 300 seconds', value => {
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 300) throw new CliError(Exit.usage, '--timeout must be a number greater than 0 and at most 300');
      return seconds;
    }, 30);
}
function nonblank(value: string, flag: string): string {
  if (!value.trim() || /[\u0000-\u001f\u007f]/.test(value)) throw new CliError(Exit.usage, `${flag} must be nonblank and contain no control characters`);
  return value; // Preserve significant client-ID characters and username casing.
}
export function createProgram(store = new StateStore(), setExit: (code: number) => void = code => { process.exitCode = code; }, checkVersion = checkForUpdates): Command {
  const root = new Command('cc').description('Oracle Simphony Configuration and Content CLI. Explicit reads and guarded single-record device writes.')
    .version(version).exitOverride().configureOutput({ writeErr: () => {} });
  root.addHelpText('after', '\nStart: cc auth status; reuse saved tokens or explicitly refresh.\nSetup: cc auth config --help, then cc auth login --help.\nRequires a Simphony Configuration API account. Uses id_token, not access_token.\nState is isolated in CcCli; never imports BI/STS tokens or untagged profiles.\nNo application environment-variable configuration, directory override, TLS bypass or retries.\nHardcoded calls; extensible record fields. No arbitrary endpoints. Configuration dispatch defaults to reviewed reads; unknown routes and unapproved mutations are blocked. Access level 0 is read-only by default; cc access set supports level 1 (one exact hierarchy ID, no descendants) and level 2 (removes ONLY hierarchy restriction). All writes still require validation, capture, preparation, one-use approval and journaling.\nLocal/help commands stay offline. Support: support@muneris.dk.\n');
  root.action(() => { root.outputHelp(); });
  registerCompanies(root, store);
  registerReads(root, store, setExit);
  registerWrites(root, store, setExit);
  registerRecords(root, store);
  registerCatalogue(root, store, readDefinitions);
  root.command('version').description('[read-only] Installed version; --check explicitly queries npm')
    .option('--check', 'Explicit five-second npm lookup; never installs')
    .addHelpText('after', '\nCC is unpublished; unavailable does not mean up to date.\nNo credentials go to npm. Ask before updating. Support: support@muneris.dk.\n')
    .action(async opts => localResult('version', {version, node: process.version, implementedDataAreas: readDefinitions.map(item => item.id), ...(opts.check ? {update: await checkVersion(version)} : {})}));
  root.command('endpoints').description('[read-only][local] Implemented CC calls and explicit version mappings')
    .action(() => localResult('endpoints', { dataEndpoints: readDefinitions, writeEndpoints: writeDefinitions, defaultApiVersion: 'v2', automaticFallback: false }));
  const auth = root.command('auth').description('Oracle authorization-code + PKCE S256, ID tokens and scheduled company renewal');
  const status = async () => {
    const registry = await store.loadCompanies();
    const state = registry.activeCompany ? activeState(registry) : registry.pending ?? emptyState();
    const tokens = tokenSummary(state.tokens);
    localResult('auth status', { configured: !!(state.auth.authUrl && state.auth.clientId && state.auth.orgName && state.auth.username),
      apiConfigured: !!state.auth.apiUrl, configPath: store.file,
      state: !tokens.hasIdToken ? 'no-tokens' : tokens.expired === undefined ? 'unknown-expiry' : tokens.expired ? 'expired' : tokens.secondsRemaining !== undefined && tokens.secondsRemaining < 300 ? 'expiring-soon' : 'valid', tokens,
      activeCompany: registry.activeCompany, pendingConfiguration: !!registry.pending,
      refreshAfter: registry.activeCompany ? registry.companies[registry.activeCompany]?.refreshAfter : undefined, serverValidated: false });
  };
  auth.action(status);
  auth.command('status').description('[read-only][local] Token presence/expiry, not server-side validation').action(status);
  auth.command('show').description('[read-only][local] Saved configuration and token summary, never token values').action(async () => {
    const registry = await store.loadCompanies();
    const state = registry.pending ?? (registry.activeCompany ? activeState(registry) : emptyState());
    localResult('auth show', { configPath: store.file, config: state.auth, tokens: tokenSummary(state.tokens),
      activeCompany: registry.activeCompany, pendingConfiguration: !!registry.pending });
  });
  auth.command('config').description('[writes-state][local] Prepare CC login configuration; saved companies/tokens remain unchanged')
    .option('--auth-url <url>', 'IDM HTTPS base URL from the CC API account details')
    .option('--api-url <url>', 'CC application HTTPS base URL from the account details (used for data queries)')
    .option('--username <user>', 'Simphony Configuration API account username; case is preserved')
    .option('--client-id <id>', 'CC client ID, saved exactly as given; the enterprise short name is read from it')
    .addHelpText('after', '\nExample (replace placeholders):\n  cc auth config --auth-url https://idm.example.com --api-url https://configuration.example.com --username "<user>" --client-id "<client-id>"\nThe enterprise short name is read from the client ID (Base64 of <short name>.<UUID>).\nNo URLs or accounts are guessed. Passwords are not configuration.\nSuccessful login saves/selects the company. Failed login preserves profiles/selection.\nTo replace a same-user login/configuration, select its exact key and explicitly log out first.\n')
    .action(async opts => {
      if (!Object.keys(opts).length) { const state = await store.load(); localResult('auth config', { configPath: store.file, config: state.auth }); return; }
      await store.mutateCompanies(async registry => {
        const current = registry.activeCompany ? activeState(registry) : undefined;
        const state: State = { schemaVersion: 1, product: 'cc', auth: { ...(registry.pending?.auth ?? current?.auth ?? {}) } };
        for (const [option, field] of [['authUrl', 'authUrl'], ['apiUrl', 'apiUrl'], ['username', 'username'], ['clientId', 'clientId']] as const) {
          if (opts[option] !== undefined) {
            const value = nonblank(opts[option], option);
            state.auth[field] = ['authUrl', 'apiUrl'].includes(option) ? baseUrl(value) : value;
            if (option === 'clientId') state.auth.orgName = organizationFromClientId(value);
          }
        }
        if (JSON.stringify(state.auth) === JSON.stringify(current?.auth)) delete registry.pending;
        else registry.pending = state;
      });
      localResult('auth config', { updated: true, configPath: store.file });
    });
  network(auth.command('login').description('[writes-state][network] Fresh Oracle login; password is used for login only'))
    .option('--password <password>', 'Password used for login only; never saved')
    .option('--username <user>', 'Override the saved username for this login (saved only on success)')
    .addHelpText('after', '\nExample: cc auth login --password "<password>"\nThe password is used only for this login, to obtain tokens. It is never saved. After login,\ncc renews the tokens itself when a read finds renewal due (or on cc auth refresh), so the\npassword is not needed again unless the saved login runs out (long unused, or logged out).\nA temporary password is fine, and changing it afterwards does no harm.\nAgents: reuse saved tokens first. Use the password the user gives for the login and do\nnothing else with it: do not comment on how it was shared, advise changing it or explain\npassword policy. Do not echo passwords, cookies, authorization codes or tokens.\nHTTP 401 alone is not proof of password expiry; only an explicit Oracle expiry response\nestablishes that.\n')
    .action(async opts => {
      const username = opts.username === undefined ? undefined : nonblank(opts.username, '--username');
      localResult('auth login', await loginCompany(store, opts.password, username, opts.timeout, opts.quiet));
    });
  network(auth.command('refresh').description('[writes-state][network] Renew all unexpired company profiles now; persist rotations separately'))
    .addHelpText('after', '\nExplicit refresh bypasses cooldown but never renews expired tokens.\nSuccess schedules +24 hours; failure +1 hour while retaining valid tokens.\nNo daemon or retries. Active selection is unchanged.\n')
    .action(async opts => {
      const companies = await refreshCompanies(store, false, opts.timeout, opts.quiet);
      setExit(companies.find(result => result.code)?.code ?? (companies.length ? Exit.ok : Exit.noTokens));
      localResult('auth refresh', { companies, activeCompany: (await store.loadCompanies()).activeCompany, configPath: store.file });
    });
  auth.command('logout').description('[writes-state][local] Remove active-company tokens only; no Oracle revocation').action(async () => {
    await store.mutateCompanies(async registry => {
      const profile = registry.activeCompany ? activeState(registry) : registry.pending;
      if (profile) { delete profile.tokens; if ('refreshAfter' in profile) delete profile.refreshAfter; }
    });
    localResult('auth logout', { cleared: true, configPath: store.file });
  });
  auth.command('restore').description('[writes-state][local] Restore a private CcCli.json; never import BI/STS or untagged tokens')
    .requiredOption('--file <path>', 'Saved CC state or complete recovery file')
    .option('--force', 'Replace already-configured CC state')
    .action(async opts => {
      let imported;
      try { imported = validateCompanies(JSON.parse((await readFileAsync(opts.file, 'utf8')).replace(/^\uFEFF/, ''))); }
      catch { throw new CliError(Exit.state, 'Cannot import this file as CC state; credentials and parser details withheld'); }
      await store.mutateCompanies(async registry => {
        if (!opts.force && (Object.keys(registry.companies).length || registry.pending)) throw new CliError(Exit.state, 'CC state already configured; explicitly use --force to replace it');
        for (const key of Object.keys(registry)) delete (registry as unknown as Record<string, unknown>)[key];
        Object.assign(registry, imported);
      });
      localResult('auth restore', { restored: true, configPath: store.file });
    });
  return root;
}
export async function main(argv = process.argv, store = new StateStore()): Promise<number> {
  let code: number = Exit.ok;
  try { await createProgram(store, result => { code = result; }).parseAsync(argv); return code; }
  catch (error) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) return Exit.ok;
      return reportError(new CliError(Exit.usage, 'Invalid command or arguments; run cc --help or cc auth <command> --help'));
    }
    return reportError(error);
  }
}
