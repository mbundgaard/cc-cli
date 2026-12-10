# Oracle CC API training: topics to raise

Prepared 2026-12-04 from a read of `src/` and the design docs at commit `dcfe7cb`.
Each item is an assumption the current implementation makes that only Oracle can confirm.
Authentication basics are left out on purpose.

## If we only get five answers

1. **Update semantics:** are `updateOrderDevices` and `updateKitchenDisplays` a full replace
   or a partial update? What happens to an omitted field, and to an explicit `null`? All the
   `writeRisks` text and the `--allow-unverified-fields` gate exist because this is unknown.
2. **Upsert:** Oracle documents update as "update/add". Is there any update-only or
   create-only guarantee, and what does `kitchenDisplays` (create) do when the object number
   already exists?
3. **Scope of a `hierUnitId` read:** does it return only records defined at that node, or
   also inherited ones? `src/captures.ts` fails the whole capture if any row carries a
   different `hierUnitId`.
4. **Response envelope:** are `items`, `count`, `totalResults`, `hasMore`, `offset` and
   `limit` guaranteed on every `get*` call, including empty results? Writes are blocked
   unless `count` and `totalResults` equal the row count exactly.
5. **Sandbox:** is there a non-production organisation where writes can be tried? Live
   updates are the largest unverified piece.

## Write behaviour

- **Child arrays:** are `panelConfiguration`, `recallReviewList`, `prodItems` and
  `kdsSettings` replaced wholesale or merged by key? Does omitting an array delete the
  children?
- **Batch shape:** the endpoints are plural, but the CLI sends one top-level object. Is that
  the intended single-record form, and what does partial success look like in a batch?
- **Success and error responses:** what is in the body of a successful write? Can HTTP 200
  carry per-record errors? What are the error format and status codes for validation,
  permission, not-found and conflict?
- **Concurrency:** is there any ETag, `If-Match` or version field for conditional writes, or
  is it last-write-wins?
- **Uncertain outcome:** after a timeout, is a repeat of the same update safe? Is there any
  idempotency key?
- **Delete:** does Oracle block deleting a KDS display that order devices still reference,
  cascade, or leave dangling references? Is it a hard delete?
- **Propagation:** when does an API change reach workstations and KDS clients, and is it the
  same path as an EMC change?
- **`options` and `optionsExt`:** what are the bit-string width and bit order (the code
  assumes 32), and is `optionsExt` read-only?
- **Field spellings:** `sortConsoldiationMethod`, the toolbar field casing and the
  lower-case v1 `getordertypenames` are hardcoded as-is. Are they stable, or will they be
  corrected?

## Reads, filtering and paging

- **`limit`:** what are the default and maximum, and is an oversized value capped silently
  or rejected?
- **Ordering:** is the order stable across pages without `orderBy`?
- **`searchCriteria`:** is there an official grammar (function list, `and`/`or`/`!`, string
  escaping, whether `where` is required, case sensitivity, nested fields, length limit)?
  `src/read-filters.ts` validates a guessed grammar.
- **`include` and `includeAll`:** what exactly does `detailed` add over `basic`? Are
  `hierUnitId` and `objectNum` always returned even when projected out? A projection without
  them fails the capture.
- **Identity keys:** is (`hierUnitId`, `objectNum`) the unique key for devices, workstations
  and menu item masters, and `lineNum` for order type names?
- **Menu item masters:** how does the body `hierUnitId` differ from the `searchCriteria`
  alternative?

## Hierarchy

- **`hierUnitId` and `hierStrucId`:** when can one unit appear under several structure IDs,
  and are both stable over time?
- **`nodeType`:** what is the full list of values? The code matches the literals `Location`
  and `RVC`. Is an RVC's `parentHierUnitId` always its location?
- **Overrides:** how does a record overridden at a lower level appear through the API?

## Permissions and audit

- **Roles:** how do EMC role privileges map to individual API endpoints? Can we build a
  read-only account and a separate write account, and restrict an API account to one
  property?
- **Missing privilege:** is it 401 or 403? The CLI treats 401 as an auth failure.
- **Workstation reads:** which nested fields hold passwords or certificates, and can they be
  suppressed?
- **`Simphony-AuditTrailRef`:** confirm the 50-character limit and allowed characters, that
  every write endpoint supports it, and where it shows in the EMC audit trail.
- **Audit trail via API:** can it be read through the API, with before and after values?
  That would complement the local record history.

## Operational limits and roadmap

- **Rate limits:** the code hardcodes 1.1 seconds between calls. What are the official
  limits, and does Oracle return 429 with `Retry-After`?
- **Refresh tokens:** what are the lifetime and rotation rules, and is `expires_in` always
  returned? Refresh is still unverified live.
- **v1 and v2:** what are the behavioural differences, is there a v1 deprecation date, and
  which calls are v2-only?
- **Releases:** how do `simphonyEnterpriseVersion` and `C&CVersion` map to the published
  Swagger, and what is the breaking-change policy for undocumented fields?
- **Coverage:** which EMC modules are not yet in the API, and what is planned?

## Answers

Record what Oracle says here, with the date and who said it, before changing any code.
