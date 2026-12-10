# Authentication and company lifecycle

The implementation is ported from BiCli's tested authentication/company lifecycle,
with CC-specific naming, state paths and strict product markers. STS shares the safety
principles, but CC follows Oracle's ID-token model like BI, not STS access tokens.
Authorized logins, v1/v2 release-version reads and scoped hierarchy/KDS/order-device reads
succeeded. Live updates, refresh and other task permissions remain unverified.

## Oracle flow

Requires API account type Simphony Configuration API, its client ID, username/password
and supplied IDM base URL. The enterprise short name is read from the client ID (see
"State and identity"). No credentials or
URLs are guessed, and BI/STS state is never imported.

1. GET `/oidc-provider/v1/oauth2/authorize` with scope openid, response_type code,
   client_id, redirect_uri apiaccount://callback, S256 code_challenge.
2. Preserve Oracle's cookie jar and POST form-encoded username/password/orgname to signin.
3. Validate the authorization callback and POST form-encoded authorization_code grant,
   client ID, verifier, redirect URI, scope and code to token.
4. Save id_token, refresh_token, PKCE verifier and obtainedAt/known expires_in only.
5. Refresh with the same token endpoint, grant_type refresh_token and refresh_token,
   preserving a rotated token even if optional expiry metadata is unusable.

Token/cookie/authorization response data is not printed or routed through response
exports. Only allowlisted machine error codes and HTTP statuses are exposed. A generic
401 does not establish password expiry; only Oracle's explicit expiry response does.
No data/auth retries, redirect following or TLS bypass. Unknown auth outcomes require
inspection before repeating login/refresh.

## The password

The password is used only for `cc auth login`, to obtain tokens. It is never saved.
After login, cc renews the tokens itself when a read finds renewal due, or at once on
`cc auth refresh` (see "Renewal, expiry, concurrency and recovery"), so the password is
not needed again unless the saved login runs out: its tokens have expired, for example
after a long time unused, or it was logged out. Then it is one login again. A temporary password is
fine, and changing it afterwards does no harm. Agents use the password the user gives
for the login and do nothing else with it: no comment on how it was shared, no advice to
change it, no password-policy remarks. Never echo or log the password or tokens.

## Common authentication contract

STS, BI and CC implement these rules locally, without a shared package or
cross-repository dependency. Their token types, account setup and private state
remain independent. STS uses access tokens; BI/CC use ID tokens.

- IDM requires verified HTTPS (HTTP only for loopback tests). No redirect following,
  TLS bypass or automatic retries. Only Oracle-supplied cookies are used unchanged.
  A cookie scoped to a domain the responding host does not belong to is dropped, as a
  browser does (seen: a load-balancer route cookie for another Oracle domain on the
  MTE2 login service); it is never stored or sent. Any other cookie error is fatal.
- Authorization accepts 2xx or 302/303; sign-in, token exchange and refresh require 2xx.
- Sign-in must not report failure. Accept only `apiaccount://callback` (optional
  trailing slash), without credentials, port, fragment or extra path, and exactly
  one nonblank code. Never navigate the callback.
- Initial login requires the product token and a refresh token. Refresh retains the
  prior refresh token when no replacement is returned; unusable optional expiry
  never discards rotated credentials or causes a guessed lifetime.
- Token values must be nonblank and contain no control characters. State imports
  reject unknown fields and foreign product state; legacy compatibility is specific
  to the owning product, never permission to relabel another CLI's credentials.
- Auth timeouts default to 30 seconds; positive fractional values up to 300 are accepted.
  Local status uses `no-tokens`, `unknown-expiry`, `expired`, `expiring-soon` (under
  five minutes remaining), or `valid`; none proves acceptance by Oracle.
- Diagnostics withhold response bodies, callback URLs, cookies and underlying
  network/cookie error text. Existing rotation, locking and recovery rules are unchanged.

Matching synthetic regression scenarios are kept inside each repository. These
alignment changes have not been revalidated with live Oracle calls.

## Documentation discrepancies and live limits

The guide's token example uses expires_in 86400 while prose says ID tokens last 14 days
and refresh tokens 15 days. Honor returned valid expires_in, never hard-code the prose.
Numeric-string lifetimes are supported; missing/invalid lifetime stays unknown.

The sign-in example shows a relative ?code= callback; the established BI implementation
validates the full apiaccount://callback redirect. The refresh description mentions
code for the prior refresh token, while the mirrored implementation uses refresh_token.
The full callback validation succeeded during the authorized login. Refresh still requires
an authorized live test.
Do not silently try alternate credentials, redirect targets or grant forms after failure.

General auth documentation labels data calls form-encoded, but individual configuration
endpoints advertise JSON. Future data clients must follow each endpoint's contract,
not reuse auth form encoding or BI data paths by assumption.

## State and identity

Fixed state directory:
- Windows: `%USERPROFILE%\AppData\Roaming\CcCli`
- macOS: `~/Library/Application Support/CcCli`
- Linux: `~/.config/CcCli`

File: CcCli.json. No application environment-variable configuration or production
state-directory override. No passwords stored. State is credential-bearing plaintext;
protect the OS user profile and backups. POSIX directories/files are created 0700/0600;
Windows state inherits user-profile security, as in BI. Do not share its directory.

Registry schema 2 requires product cc; individual schema-1 snapshots also require
product cc. Untagged/BI/STS profiles and registries are rejected, including forced
restore. This is a compatibility safeguard, not a way to certify a manually relabeled
credential's entitlement. Never relabel another product's tokens to bypass isolation.
CC-tagged single-profile snapshots can be restored into a company registry.

The enterprise short name always comes from the client ID: Oracle issues it as Base64 of
`<short name>.<UUID>`, and `auth config --client-id` reads the short name from it. There
is no `--org` option, and a client ID without that form is refused. The client ID itself
is saved and sent to Oracle unchanged (padding included).

Company key: enterpriseShortname plus lowercase auth hostname, excluding
scheme/port/path/query/fragment. Keep configured URLs intact after validation; usernames
retain case.

Saved profiles follow their client ID when the state is loaded. A profile saved with a
different short name moves to the key its client ID gives, keeping its tokens and
renewal schedule, and the selection follows it; the file is rewritten on the next state
change. If that key is already taken by another profile, the profile stays under its old
key and nothing is merged. A saved profile whose client ID does not carry a short name
stays listed and usable with its tokens, but login refuses it until `auth config
--client-id` gives a client ID in Oracle's form. Configuration changes are staged, with
no mutation to active profiles/tokens until successful login. Failed login preserves them.

Same key and username with unexpired or unknown-expiry ID token skips duplicate login
without password/network and does not change selection. Select exact keys explicitly.
To replace same-user configuration, select the exact key, log out, configure and log in.
Logout clears active tokens only, without revocation. Deleting an active profile clears
selection; no replacement is chosen. Confirm deletion intent first.

## Renewal, expiry, concurrency and recovery

Explicit auth refresh bypasses cooldown and processes all profiles, persisting each
rotation independently. Future protected reads call the internal shared executor:
validate/read input once, pin company, renew due active/inactive profiles, reload the
same company and send once with its ID token. `server-version` uses this shared lifecycle.

Success schedules +24 hours; Oracle failure schedules +1 hour, retaining still-valid
tokens. Recheck under the lock. Known-expired token sets are removed before renewal,
keeping configuration and requiring fresh login. Unknown-expiry tokens are retained;
refresh is not attempted with a guessed lifetime. No timer/daemon or automated login.

Lock -> load/validate -> mutation -> write exclusive temporary file -> sync -> atomic
rename. Failure to persist is not treated as an Oracle refresh failure. A complete
recovery copy is retained when rename fails; it may hold already-rotated credentials.
Resolve filesystem access and restore the protected copy, rather than blindly repeating
login/refresh with old tokens. No automatic stale-lock deletion or recovery-file cleanup.

`auth restore --file <private-copy> --force` explicitly replaces configured CC state;
without force it refuses to replace existing state. Import validation errors hide
credential content and parser excerpts.

References: [Authentication](https://docs.oracle.com/en/industries/food-beverage/simphony/ccapi/topic_38.html),
[account type](https://docs.oracle.com/en/industries/food-beverage/simphony/ccapi/topic_39.html),
[authorize](https://docs.oracle.com/en/industries/food-beverage/simphony/ccapi/topic_40.html),
[sign-in](https://docs.oracle.com/en/industries/food-beverage/simphony/ccapi/topic_41.html),
[token](https://docs.oracle.com/en/industries/food-beverage/simphony/ccapi/topic_42.html).
