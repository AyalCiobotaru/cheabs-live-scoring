# Pool Tracker and Live Scoring Integration Design

## Status

- Phase: local implementation
- Implementation: central and bound Apps Script source implemented locally; deployment not performed
- Current branch: installation and live configuration handoff
- Last updated: 2026-12-02

## Objective

Connect a tournament Pool Tracker Google Sheet to a specific Cheabs Live Scoring event so that finalized pool-play matches are written back into the correct tracker cells automatically.

The intended operator flow starts inside the Pool Tracker:

1. An operator creates or copies a Pool Tracker workbook for a tournament.
2. The operator runs a sheet-bound Apps Script action to connect the tracker to a Live Scoring event.
3. The integration records an explicit mapping between Live Scoring pools/matches and tracker sheets/cells.
4. When a mapped match becomes final, its final set scores are delivered to the integration.
5. The integration validates and idempotently writes the result to the tracker.
6. Corrections and reopened matches follow a separately defined policy.

## Confirmed Codebase Facts

### Live Scoring

- The server persists events and exposes event, pool, and match HTTP endpoints.
- Pool matches have stable event code, pool ID, and match ID identifiers.
- A finalized match contains team seeds, per-set scores/finality, court, work-team seed, final state, and an `updatedAt` timestamp.
- Match saves publish an Ably `match-updated` message on `cheabs:live-scoring:event:<EVENT_CODE>`.
- Existing Ably tokens grant broad publish, subscribe, and history access across all scoring channels.
- Match-final publication is currently the same `match-updated` message used for ordinary edits; consumers distinguish finality from `match.final`.
- Final matches can be reopened by an authorized user, so finality is not immutable.

### Pool Trackers and Apps Script

- Pool Tracker bracket layouts are spreadsheet templates with known sheet structures and hard-coded bracket cell addresses in the importers.
- The tracker `Teams` tab contains team names, division-sheet names, and player references.
- Sheet-bound Apps Scripts currently populate teams and later import completed tournament standings.
- Apps Script is execution- and trigger-based; it cannot operate as a durable WebSocket or Ably subscriber.
- A sheet-bound script can initiate HTTP requests, expose a deployed `doPost` web app, and run scheduled triggers.

## Important Architecture Correction

The Pool Tracker Apps Script cannot stay connected as a realtime subscriber. “Connect” therefore needs to mean registration, not opening a durable listening process.

Viable delivery models:

1. **Server-to-Apps-Script webhook:** the sheet registers a callback and mapping; the Live Scoring backend delivers finalized-match events to an Apps Script `doPost` endpoint.
2. **Server-to-Google-Sheets:** the sheet registers its spreadsheet ID and mapping; the Live Scoring backend writes through the Google Sheets API using a service account or OAuth grant.
3. **Apps-Script polling:** the sheet stores an event connection and a timed trigger polls a Live Scoring integration endpoint for changes.

Directly giving the sheet a broad Ably token and attempting to subscribe is rejected because Apps Script cannot maintain the connection and the existing channel token is too permissive for this use.

## Existing Importer Limitations and Risks

These are retained for later review even when they are not directly changed by this integration.

### Template coupling

- Bracket and placement extraction uses hard-coded cell addresses for every supported tracker size.
- A tracker-template layout change can break imports.
- A layout change that still leaves plausible values in the old cells could produce incorrect results instead of a clear failure.
- Template versions are not identified or negotiated explicitly.

### Multi-workbook consistency

- Updates spanning Pool Tracker, Roster DB, and standings workbooks are not transactional.
- A failure after some writes can leave the workbooks in a partially updated state.
- Script locks prevent some concurrency but do not provide rollback across spreadsheets.
- Replace operations do not necessarily restore all related persistent data to an earlier state.

### Configuration and deployment

- Workbook and Roster DB IDs are hard-coded in source.
- Apps Script files appear to be copied into projects manually; no `clasp` or equivalent deployment synchronization is present.
- Installed script versions may drift between workbooks.
- Local source and live deployed Apps Script cannot currently be proven identical from the repository.

### Preview and concurrency

- Preview signatures cover dialog inputs, not immutable snapshots of every source and destination workbook.
- Import recomputes its plan, but the operator does not review the recomputed plan if external sheets changed after Preview.
- Concurrent manual edits can race with an import.
- Row-number-based plans may become stale when rows are inserted or removed between preparation and application.

### Tournament metadata

- The 6s importer does not perform the same detailed conflict validation on an existing `Tournaments` row as the RevCo importer.
- Existing tournament identity depends on a manually entered tournament ID and season.
- Similar tournament names are not sufficient identity and can conceal mapping mistakes.

### Identity and normalization

- Team matching is based heavily on normalized names.
- Renames, punctuation differences, and two distinct teams normalizing to the same value require manual resolution.
- RevCo and 6s use different team persistence models and team-ID strategies.
- Player name conversion assumes a relatively simple first-name/last-name format.

### Test and operational coverage

- The repository has no aggregate `npm test` command for these workflows.
- Apps Script tests are invoked individually and mock only parts of Google Apps Script behavior.
- No automated end-to-end test exercises real Google workbooks and a deployed script.
- There is no visible integration audit log, dead-letter queue, retry dashboard, or repair workflow.

## New Integration Risks to Resolve

- Authentication between a sheet-bound script and Live Scoring.
- Authorization: who may connect or disconnect a tracker from an event.
- Preventing one tracker from subscribing to or overwriting another tournament.
- Stable mapping from event/pool/match IDs to tracker spreadsheet, sheet, and cells.
- Detecting tracker-template version and rejecting incompatible layouts.
- Idempotency when the same final event is delivered more than once.
- Ordering when a final, reopen, correction, and re-final arrive close together.
- Recovery after webhook or Sheets API failure.
- Avoiding score overwrite when tracker cells were edited manually.
- Auditability of automatic changes and operator-visible sync status.
- Handling deleted pools, replaced schedules, renamed teams, and regenerated match IDs.
- Handling playoff matches separately from pool-play matches.
- Ensuring public realtime credentials cannot mutate events or read unrelated event channels.
- Defining the source of truth when Live Scoring and the tracker disagree.

## Decision Tree

### Branch 1: Delivery ownership

**Question 1:** Which system should own delivery and Google Sheet writes?

Options under consideration:

- A. Live Scoring backend delivers signed final-match webhooks to Apps Script, and Apps Script writes its bound tracker.
- B. Live Scoring backend writes directly to the tracker through the Google Sheets API.
- C. Apps Script polls Live Scoring on a timed trigger and writes changes locally.

Decision:

- The Apps Script layer owns all Google Sheet reads and writes.
- Live Scoring must remain unaware of tracker layouts and Google Sheets credentials.
- Live Scoring should only publish messages.
- Prefer reusing the existing `match-updated` publication instead of adding a separate `match-finalized` publication.

Recommended interpretation:

- The Live Scoring server publishes its existing authoritative `match-updated` message to Ably.
- An Ably Integration Rule forwards matching channel messages to an Apps Script web endpoint.
- Apps Script ignores non-final messages and messages not published by the server.
- Apps Script performs mapping, validation, idempotency, and tracker writes.

Current implementation state:

- The duplicate browser publication has been removed locally; the server is the sole match publisher.
- The Apps Script receiver still accepts only the server-authored message (`clientId: server`).
- Delivery remains idempotent because webhook systems can retry.

Status: delivery owner and receiver topology decided.

#### Branch 1A: Apps Script receiver topology

**Question 2:** Should all trackers use one centrally deployed Apps Script webhook receiver, or should every tracker have its own deployed webhook URL?

Option A — central Apps Script receiver:

- One Ably Integration Rule forwards scoring messages to one stable Apps Script deployment.
- The receiver maintains event-to-spreadsheet registrations and opens the correct tracker by spreadsheet ID.
- The bound tracker script provides the Connect/Disconnect UI and registers with the central Apps Script service.
- Apps Script still owns all Google Sheet writes; Live Scoring only publishes messages.
- Deployment, retries, schema upgrades, and audit behavior are consistent across trackers.

Option B — one receiver deployment per tracker:

- Each copied tracker must deploy and authorize its own `doPost` web app.
- A new Ably Integration Rule or routing configuration is needed for every tracker URL.
- Setup is substantially more complex and deployments can drift.
- The receiving code runs inside the tracker’s own bound project.

Decision: use one central Apps Script receiver for all Pool Trackers.

Rationale:

- Ably needs one stable webhook destination.
- Tracker copies register with the receiver rather than requiring a new deployment and Ably rule.
- Apps Script retains ownership of all Google Sheet writes.
- Live Scoring remains unaware of Google Sheets and tracker layouts.

Status: receiver topology and standalone central project location decided.

#### Branch 1B: Central Apps Script project location

The original Pool Tracker spreadsheet can technically host the central bound Apps Script and its web-app deployment. Spreadsheet copies receive copied bound-script code, while the original project deployment remains associated with the original project.

However, using the template's bound project for central infrastructure has drawbacks:

- Every editor of the original spreadsheet can edit the central receiver code.
- Production receiver lifecycle becomes coupled to the template spreadsheet's ownership and sharing.
- Registry data and secrets must not be stored in a template tab that gets copied into every tournament.
- It is easy for copied local code and central deployed code to drift or be confused operationally.

Recommended structure:

- Original Pool Tracker bound script: copied setup UI, Connect/Disconnect actions, template inspection, and local status display.
- Standalone central Apps Script project: stable `doPost` receiver, registration store, validation, audit log, idempotency, and cross-spreadsheet writes.
- Registered tracker copies must be editable by the identity that deployed the central web app, normally through a shared drive/folder or explicit sharing.

**Question 3:** Should the central receiver be a standalone Apps Script project as recommended, or should it be bound to the original Pool Tracker template despite the lifecycle and access coupling?

Decision: use a standalone central Apps Script project.

Status: decided.

#### Branch 1C: Tracker registration

No code, deployment, or Ably rule should be changed for each tracker copy. Each copied Pool Tracker registers itself through a Connect action in its bound script.

Proposed registration flow:

1. The director creates a tournament by copying the Pool Tracker template.
2. The copied bound script exposes **Connect to Live Scoring**.
3. The script validates the tracker structure and template version.
4. The director identifies the Live Scoring event.
5. The script reads its own spreadsheet ID and derives or collects the pool/match mapping.
6. It submits a registration to the central Apps Script project.
7. The central registry stores the connection and mapping.
8. The tracker displays Connected status and the mapped event/pools.

Minimum registration data:

- Live Scoring event code.
- Tracker spreadsheet ID.
- Tracker template identifier and version.
- Live Scoring pool ID to tracker sheet/tab mapping.
- Live Scoring match ID to exact tracker score-cell mapping.
- Registration revision, created/updated timestamps, and connection status.
- Last applied `match.updatedAt` per mapped match for state ordering and idempotency.
- Last delivered Ably message ID and last successful sync details for delivery diagnostics only.

Runtime routing:

1. Ably forwards an existing message to the central Apps Script receiver.
2. The receiver accepts only authenticated, server-authored `match-updated` messages.
3. It reads `eventCode`, `poolId`, and `match.id`.
4. It queries the central registry for active matching registrations.
5. It validates the registration revision and tracker template before writing.
6. It writes the mapped score cells and records the delivery outcome.

No routing decision may depend only on tournament name, pool title, team name, court number, or sheet position. Those fields are mutable or non-unique.

**Question 4:** Can one Live Scoring event legitimately feed more than one Pool Tracker spreadsheet—for example separate Mens, Womens, facilities, or divisions—or should an event be allowed exactly one connected tracker?

Decision:

- One Live Scoring event may have exactly one active Pool Tracker registration.
- A tracker may contain multiple division tabs for Mens and Womens pools in the same event.
- Pool-level routing occurs within that single registered spreadsheet.
- A second tracker registration for the event must be rejected unless the existing registration is explicitly disconnected or transferred.

Status: decided.

#### Branch 1D: Pool-to-tab cardinality

Original restriction, later superseded in part: TDs still begin by copying the approved master tracker, but Connect now performs tab deletion, copying, renaming, population, and mapping after preview and confirmation.

Confirmed tracker flow:

1. The TD copies the Pool Tracker workbook.
2. The copied workbook initially contains `Teams` and pool-size templates such as `3 Teams` through `12 Teams`.
3. The TD deletes unused templates.
4. The TD copies a template when another division needs the same size.
5. The TD renames retained templates to divisions such as `Mens BB`, `Womens BB`, `Mens AA`, `Womens AA`, or `RevCo AA`.
6. A renamed division tab may contain more than one internal pool.

Confirmed examples from the current template:

- The 8-team layout contains internal Pool A and Pool B sections.
- The 10-team layout contains internal Pool A and Pool B sections.
- The 12-team layout contains internal Pool A, Pool B, and Pool C sections.
- Match numbers restart within each internal pool.
- Score-cell positions and playoff formulas depend on the original size template.

Decision:

- A tracker tab represents a division, not necessarily one pool.
- A registration maps a Live Scoring pool to `{ sheetId, sheetName, internalPoolKey }` rather than only a tab.
- `internalPoolKey` represents structural sections such as Pool A, Pool B, or Pool C.
- Match mapping is scoped by that internal pool section because match numbers repeat.
- This discovery-based proposal was superseded by Live Scoring-driven tracker generation from a structurally fresh copy.

Status: decided.

#### Branch 1E: Mapping Live Scoring pools to internal tracker pools

Candidate automatic mapping process:

1. Inspect every non-`Teams` tab and identify its original template layout from structural markers rather than its renamed tab title.
2. Detect every internal pool section and its team slots, schedule rows, and score cells.
3. Read the populated team names for each internal pool.
4. Fetch or collect the Live Scoring event's pools and team names during Connect.
5. Match each Live Scoring pool to the tracker internal pool whose normalized team set is identical.
6. Present the complete proposed mapping to the TD for confirmation before registration.
7. Require manual selection only when team-set matching is missing or ambiguous.

This preserves the current tracker flow and avoids guessing solely from tab names such as `Womens BB`.

Decision: reverse the setup direction. Live Scoring is configured first and becomes the setup source for the copied Pool Tracker.

Revised operator flow:

1. The TD creates the complete event, pools, teams, schedules, formats, and courts in Live Scoring.
2. The TD copies the unchanged master Pool Tracker workbook into the tournament folder.
3. In the copy, the TD selects **Connect to Live Scoring** and enters the Live Scoring event ID/code.
4. The Apps Script fetches the persisted event from Live Scoring.
5. It validates that the event can be represented by existing Pool Tracker templates.
6. It presents a complete setup preview: retained/deleted/copied/renamed tabs, division-to-template choices, teams, internal pools, schedules, courts, and every match-to-cell mapping.
7. After confirmation, Apps Script configures the copied tracker and registers its stable mapping with the central receiver.
8. No source-code, deployment, or Ably configuration changes are required for the tournament.

This removes the need to infer mappings between two independently configured schedules and makes stable Live Scoring pool/match IDs available while the tracker is being constructed.

Status: setup direction and unsupported pool-size handling decided.

#### Branch 1F: Supported tracker layout patterns

The current master tracker templates are not selected safely by total team count alone. They represent exact pool layouts:

- `3 Teams`: one 3-team pool.
- `4 Teams`: one 4-team pool.
- `5 Teams`: one 5-team pool.
- `6 Teams`: one 6-team pool.
- `7 Teams`: one 7-team pool.
- `8 Teams`: two 4-team pools.
- `10 Teams`: two 5-team pools.
- `12 Teams`: three 4-team pools.
- `9 Teams (Beta)`: structurally different and not currently supported by the importers.

Therefore:

- `[4, 4]` may use `8 Teams`.
- `[5, 5]` may use `10 Teams`.
- `[4, 4, 4]` may use `12 Teams`.
- `[6]` may use `6 Teams`.
- A division with `[3, 3]`, `[3, 4]`, `[4, 5]`, or another unmatched combination has no single existing combined template.

The setup must compare the exact Live Scoring pool-size pattern with supported tracker structures. It must not silently choose a template from the total number of teams.

**Question 5:** When a division has multiple pools but no matching combined template, should the setup create one renamed single-pool tab per Live Scoring pool, or reject the event as unsupported until the tracker has a corresponding combined template?

Recommendation: create separate tabs from the existing single-pool templates when every individual pool size is supported, while preserving combined templates for the exact `[4,4]`, `[5,5]`, and `[4,4,4]` layouts. Reject only pool sizes or schedules that no existing template can represent.

Decision:

- When an exact combined template exists, use it.
- Otherwise, create one tab per Live Scoring pool from the existing single-pool template matching that pool's team count.
- Reject only a pool size or schedule that no existing single-pool template can represent.

Status: supported patterns and duplicate-division tab naming decided.

#### Branch 1G: Generated tab names and canonical division identity

Separate tabs for pools in the same division require distinct visible tab names because Google Sheets does not allow duplicate titles.

The existing 6s importer currently derives division from the tab name by removing only a leading gender label. Therefore a generated title such as `Womens BB - Pool A` would incorrectly produce a standings division such as `BB - Pool A` unless the importer changes.

Recommended design:

- Visible tab title: `Womens BB - Pool A`, `Womens BB - Pool B`, etc.
- Canonical metadata stored during generation: category `Womens`, division `BB`, Live Scoring pool ID, pool label, template type, and mapping revision.
- Live synchronization uses stable IDs and metadata, never the visible title.
- Tournament standings importers read canonical metadata first and retain structural/name parsing only as a legacy fallback.
- Existing combined templates may keep the simpler division title such as `Womens BB` while their internal Pool A/B/C sections carry separate pool IDs in metadata.

**Question 6:** Is `Womens BB - Pool A` / `Womens BB - Pool B` an acceptable visible naming convention for generated separate tabs?

Decision: yes.

Generated separate-tab naming convention:

- `Womens BB - Pool A`
- `Womens BB - Pool B`
- `Womens BB - Pool C`
- Equivalent category/division prefixes for Mens and RevCo.

The suffix distinguishes visible tabs only. Canonical category, division, pool ID, and mapping identity remain stored separately and do not depend on parsing the visible title.

Status: decided.

#### Branch 1I: Schedule source of truth

The TD completes Live Scoring setup before generating the tracker, but existing tracker templates contain predefined schedule formulas, match order, and work assignments.

Two policies are possible:

1. **Exact Live Scoring mirror:** Apps Script writes the Live Scoring match order, participating teams, work assignments, and court information into the generated tracker sections. Existing template formulas may be replaced where necessary, while standings/playoff formulas are preserved.
2. **Template compatibility requirement:** Apps Script preserves the tracker schedule formulas and permits connection only when the Live Scoring schedule exactly matches the selected template's matchups and work assignments. Match row order may be mapped if identity is unambiguous, but material schedule differences block setup.

Recommendation: Live Scoring should be the source of truth and the tracker should mirror it exactly, because requiring the TD to configure Live Scoring and then conform it manually to hidden template assumptions undermines the proposed setup flow. The setup preview must disclose any template formulas or schedule cells that will be replaced.

**Question 8:** Should the generated tracker mirror the exact Live Scoring match order and work assignments, even when that requires replacing schedule formulas in the copied tracker template?

Decision:

- Schedule differences should normally never occur because supported Live Scoring setup and tracker templates should agree.
- If a difference does occur, Live Scoring is the source of truth.
- Apps Script must mirror the exact Live Scoring match order, team assignments, work assignments, and relevant court data.
- The setup preview must identify every schedule formula or value that will be replaced before the TD confirms.
- Standings, ranking, and playoff formulas outside the required schedule cells must be preserved.

Status: decided.

#### Branch 1H: Compatibility with standings importers

Current behavior was verified in `chrva_proxy`.

Sixes importer:

- Accepts one `divisionSheet` and one template per Preview/Import operation.
- Filters `Teams` columns by an exact row-2 match to that one tracker tab name.
- Requires the selected roster count to equal the selected template's total-team count.
- Derives standings division by stripping only a leading Mens/Womens label from the tab name.
- Detects existing Results using only `tournamentId + season`.
- A second tab imported under the same tournament ID fails unless Replace is selected.
- Replace deletes every existing Results row for that tournament ID and season, including results imported from the first tab.
- Using a different tournament ID per pool would incorrectly model one tournament as multiple tournaments and affect tournament-level metadata and points multipliers.

RevCo 4s importer:

- Reads every team column from the tracker `Teams` tab.
- Detects an optional division row but uses it only to validate that referenced sheets exist; it does not filter the roster to the selected tab.
- Requires the entire roster count to equal the one selected template's total-team count.
- The dialog selects fixed template names and reads the sheet with that same name.
- Existing Teams and Results are keyed by `tournamentId + season`; Replace removes all rows for that tournament.
- Therefore separate renamed same-division tabs cannot currently be imported together as one RevCo tournament.

Conclusion:

- The proposed generated separate-tab fallback is incompatible with both current tournament importers if each tab is imported independently.
- This cannot be solved safely with tab naming alone.
- The correct compatibility change is an event-level import plan that aggregates every mapped tab/internal pool belonging to the tournament before validating and applying one Tournaments/Teams/Results update.
- The stable registration produced during Connect can provide the exact tab, internal-pool, canonical division, and Live Scoring IDs needed by that aggregate import.

**Question 7:** Should the existing standings import action be changed from importing one selected tracker tab to importing the entire connected Live Scoring event in one previewed operation?

Decision: defer this work until after the Live Scoring to Pool Tracker connection is working.

Post-connection to-do:

- Update the Sixes Pool Tracker to Regional Standings importer to aggregate all registered tabs/internal pools for the connected event.
- Update the RevCo 4s Pool Tracker to Regional Standings importer to aggregate all registered tabs/internal pools for the connected event.
- Preserve or deliberately migrate the legacy single-tab import paths.
- Preview and apply each tournament as one logical standings import so multiple tabs do not collide on `tournamentId + season`.

Status: deferred and explicitly out of scope for the first connection implementation.

### Branch 2: Connection and authorization

#### Branch 2A: Who may connect

Decision:

- Only signed-in CHRVA Google Workspace users may connect a tracker.
- Personal Google accounts are not supported for connection management.
- The connecting user must have edit access to the copied Pool Tracker.
- The registration records the connecting user's Workspace email and timestamp for audit.
- Do not transmit or store the Live Scoring admin password in the tracker or central Apps Script.

Proposed deployment split:

- A domain-restricted registration deployment handles Connect/Disconnect/Transfer actions from signed-in CHRVA users.
- A separate webhook deployment receives Ably deliveries and does not provide connection-management actions.
- Both deployments use the same standalone central Apps Script code and registry but have different access surfaces.

Status: decided.

#### Branch 2B: Disconnect and transfer authority

An event can have exactly one active tracker, so recovery from a mistaken, obsolete, or inaccessible registration must be controlled.

**Question 9:** Who may disconnect or transfer an existing event registration: only the CHRVA user who created it, any CHRVA user who can edit the currently registered tracker, or a designated integration-admin allowlist?

Recommendation: allow the original connector and designated integration admins. Do not rely only on current tracker edit access because a tracker may be deleted, moved, or shared incorrectly precisely when recovery is needed.

Decision:

- The original CHRVA Workspace user who connected the tracker may disconnect or transfer it.
- Additional specifically designated CHRVA organization members may disconnect or transfer registrations.
- Designated administrators are maintained in central configuration and can be changed later without updating tracker copies.
- Ordinary tracker editors do not automatically receive transfer authority.
- Every disconnect or transfer records actor, timestamp, old tracker, new tracker, and reason where supplied.

Status: decided.

#### Branch 2C: Central receiver access to tracker copies

The webhook deployment executes under its deploying Workspace identity. That identity must be able to open and edit every connected Pool Tracker copy.

Possible operating models:

1. All tournament trackers live in a shared drive or folder where the central deployment identity already has editor access.
2. The TD explicitly shares each copied tracker with the central deployment identity before Connect.
3. Connect attempts to grant access automatically, if Workspace policy and the caller's permissions allow it.

Recommendation: use a dedicated CHRVA automation identity and a controlled shared drive/folder. Connect must verify edit access before making any tracker changes or creating the registration. Automatic sharing can be a convenience but should not be the only access model.

**Question 10:** Will all tournament tracker copies be placed somewhere a designated central CHRVA automation/deployment account can already edit, or must the Connect flow arrange sharing for each new copy?

Decision:

- Every tournament Pool Tracker copy will be placed in the CHRVA Shared Drive with Drive ID `0AHWrAO_N7aMQUk9PVA`.
- Trackers may be nested in arbitrary subfolders within that Shared Drive.
- The central deployment identity is expected to have access through Shared Drive membership; Connect does not manage per-file sharing.
- Connect must verify the copied spreadsheet's actual `driveId` equals the configured Shared Drive ID before preview or registration.
- Folder names and paths are not sufficient proof because they are mutable and non-unique.
- Connect must also verify the central receiver can open the tracker for editing before applying setup.

Status: decided.

#### Branch 2D: Authenticating Ably webhook delivery

Ably can sign webhook requests using `X-Ably-Signature`, but Google Apps Script `doPost(e)` does not expose arbitrary HTTP request headers. A public Apps Script web app therefore cannot directly verify Ably's signature header.

Practical options:

1. Configure the Ably webhook URL with a long random bearer secret in its query string. Apps Script validates `e.parameter` before parsing or processing the body. Store the secret only in central Script Properties and Ably configuration.
2. Put a small external HTTPS verifier in front of Apps Script. It verifies Ably's signed headers, then forwards authenticated data to Apps Script using a separate secret.
3. Do not authenticate the webhook, which is rejected.

Recommendation for the first version: use a high-entropy query-string bearer secret, HTTPS, strict payload validation, server-author filtering, idempotency, and secret rotation support. Record a later hardening option for a header-aware verifier if the risk warrants another service.

**Question 11:** Is a secret webhook URL acceptable for the first version, or do you want a separate header-aware verifier service so Ably signatures can be validated cryptographically?

Decision: a secret webhook URL is acceptable for the first version.

Required controls:

- Generate a high-entropy random secret; never use an event code, spreadsheet ID, user email, or guessable phrase.
- Store it only in central Apps Script Script Properties and the Ably Integration Rule URL.
- Require HTTPS.
- Reject missing or mismatched secrets before parsing or logging the payload.
- Validate Ably envelope shape, expected app/channel pattern, message name, `clientId: server`, event code, pool ID, match ID, and field types.
- Process idempotently because authenticated webhook deliveries may still be retried.
- Support secret rotation with a short overlap window for current and next secrets.
- Never place the secret in tracker sheets, copied bound scripts, user-visible status, or audit logs.
- Retain a future hardening option for a header-aware verifier service.

Status: decided.

#### Branch 2E: Final-match reopen behavior

The existing `match-updated` message is published for ordinary scoring, finalization, reopening, and corrected re-finalization.

The receiver can distinguish these transitions:

- `match.final: true` writes finalized set scores.
- A newer `match.final: false` for a previously applied final means the match was reopened.
- A later `match.final: true` is a corrected re-finalization.

Possible reopen policies:

1. Clear the mapped tracker score cells immediately when the match is reopened.
2. Leave the old final scores until the corrected match is finalized again.
3. Mark the tracker result as stale without clearing it, which would require adding a visible status mechanism to the existing tracker.

Recommendation: clear only the mapped score cells on reopen. Live Scoring is the source of truth, and leaving an old final in the tracker would continue affecting standings and playoff formulas as though it remained valid. Record both the original final and clearing action in the audit log.

**Question 12:** When a finalized match is reopened in Live Scoring, should Apps Script immediately clear that match's tracker score cells?

Decision: yes.

Required behavior:

- When a mapped match transitions from an applied final state to a newer `match.final: false` state, clear all mapped set-score cells for that match.
- Do not clear team, work-team, schedule, formula, or mapping cells.
- Record the prior tracker values, Live Scoring `updatedAt`, delivery/message ID, and clearing result in the audit log.
- Ignore duplicate reopen deliveries after the clear is already applied.
- Ignore an older out-of-order `final: false` message if a newer final or reopen state has already been processed.
- Receiving `final: false` before the match has ever been applied as final is a no-op because tracker score cells should still be blank.
- A newer corrected `final: true` writes the corrected scores normally.

Status: decided.

#### Branch 2F: Manually edited tracker score conflicts

A mapped tracker score cell may already contain a value because a TD or scorekeeper entered or corrected it manually.

Possible policies when a newer Live Scoring final disagrees:

1. Overwrite tracker values automatically and audit the previous values.
2. Refuse the write, log a conflict, and require manual resolution.
3. Overwrite only when the previous values were written by the integration, but treat independently entered values as conflicts.

Recommendation: because Live Scoring has been selected as the source of truth, overwrite mapped score cells with the newer authoritative final and retain the previous tracker values in the audit log. Never overwrite outside the exact mapped score cells. A visible sync warning should identify that a manual value was replaced.

**Question 13:** If mapped tracker score cells contain different manually entered values, should the newer Live Scoring final overwrite them automatically?

Decision: yes.

Required behavior:

- A newer authoritative Live Scoring final overwrites different values in the exact mapped score cells.
- Capture previous cell values before writing.
- Record the conflict, prior values, new values, actor/source, match ID, and timestamps in the audit log.
- Surface a visible synchronization warning to the TD.
- Do not overwrite team names, schedule cells, formulas, formatting, or any cell outside the match's registered score ranges.
- An older or duplicate delivery may not overwrite a newer applied state.

Status: decided.

#### Branch 2G: Pool-play versus playoff synchronization

Current publication behavior differs:

- Pool-play match changes publish the existing `match-updated` event with pool ID and match data.
- Playoff scoring is persisted through separate playoff endpoints and currently publishes broader event updates rather than the same pool `match-updated` contract.
- Pool Tracker playoff participants are formula-driven from pool results, but playoff score cells still require a distinct mapping if they are to synchronize.

Options:

1. Phase 1 synchronizes pool-play matches only; playoff scores remain outside this connection initially.
2. Phase 1 also synchronizes playoffs by consuming broader event updates and defining playoff-bracket mappings.
3. Add a dedicated playoff match publication, which conflicts with the preference to avoid new messages unless necessary.

Recommendation: phase 1 should synchronize pool play only. Validate the connection, routing, corrections, and tracker generation before adding playoff-specific mapping and event handling.

**Question 14:** Should the initial connection synchronize pool-play matches only, or must it also update playoff bracket scores?

Decision: synchronize pool-play matches only in the initial implementation.

Required boundaries:

- Generate and register mappings only for pool-play match score cells.
- Do not write playoff bracket score cells from Live Scoring.
- Preserve existing tracker formulas that derive playoff participants from pool standings.
- Ignore playoff update publications for this integration.
- Document playoff score synchronization as a possible later phase, not an implicit part of the first release.

Status: decided.

#### Branch 2H: Fresh-copy requirement and reconnect behavior

The setup process can delete, copy, rename, and populate tracker tabs. Running it against a tracker that already contains tournament scores or manual changes is materially riskier than running it against a fresh master copy.

Options:

1. Connect only accepts a structurally fresh copy of the approved master tracker.
2. Connect may rebuild an existing tracker after preview and confirmation.
3. Initial Connect requires a fresh copy, while a separate Reconnect/Repair action validates and repairs mappings without rebuilding tournament content.

Recommendation: option 3. Initial setup should fail safely if it detects populated score cells, renamed/generated connection metadata, or material template drift. Reconnect/Repair should never delete tabs or replace formulas automatically; it should reconcile registration and report differences.

**Question 15:** Should initial Connect require a fresh copy of the master Pool Tracker, with a separate non-destructive Reconnect/Repair action for an existing connected tracker?

Decision:

- The first release provides Connect only.
- Connect requires a structurally fresh copy of the approved master Pool Tracker.
- Reconnect/Repair is deferred.
- Connect refuses trackers with existing integration metadata, populated pool-play score cells, generated tournament tabs, missing required templates, or material structural/template drift.
- The preview may describe intended destructive template cleanup, but no changes occur until confirmation.
- A failed or partially applied setup must be recoverable by discarding the copy and starting again from a fresh master copy.

Status: decided.

#### Branch 2I: Live Scoring topology changes after Connect

Stored mappings depend on stable pools, teams, matches, match IDs, and schedule rows. Changing those after Connect can invalidate routing.

The first release has no Reconnect/Repair action, so it cannot safely remap an existing tracker automatically.

Recommended policy:

- Event name and non-structural display changes may continue.
- Score changes, finalization, reopening, and corrected re-finalization are expected.
- Adding/removing pools, changing teams between pools, regenerating schedules, adding/removing/reordering matches, or replacing match IDs invalidates the connection.
- If the central receiver observes an existing `pool-setup-updated`, pool deletion, or event update that changes the registered topology fingerprint, it suspends score writes and records a clear error.
- Recovery in the first release is to create another fresh tracker copy and Connect it through the explicit transfer flow.

**Question 16:** After Connect, should any pool/team/schedule topology change invalidate and suspend the connection, requiring a fresh tracker copy and transfer for the first release?

Decision: yes.

Required behavior:

- Store a topology fingerprint at Connect covering pool IDs, team IDs/seeds, match IDs, match participants, order, and registered cell mapping.
- A newer topology-changing event suspends the registration before any further score writes.
- Record the mismatch and triggering message in the audit log.
- Do not attempt automatic remapping in the first release.
- Score edits, finalization, reopening, and re-finalization do not invalidate the connection.
- Recovery is a fresh tracker copy followed by an authorized registration transfer.

Status: decided.

#### Branch 2J: Recovery from missed webhook delivery

Ably webhook retry is useful but not permanent, and Apps Script executions can fail because of quotas, transient Google errors, locks, or temporary unavailability. A finalized match could otherwise remain missing from the tracker indefinitely.

Options:

1. Rely only on webhook delivery and audit failures.
2. Add a scheduled central Apps Script reconciliation trigger that periodically fetches persisted Live Scoring state for active registrations and applies missing/newer match states.
3. Add a manual Resync action, which conflicts with the first-release Connect-only UI decision unless treated as an administrative recovery tool.

Recommendation: use webhooks as the primary path and a scheduled reconciliation trigger as a safety net. Reconciliation uses the same topology fingerprint, ordering, idempotency, and mapped-cell validation as webhook processing. It must suspend rather than repair topology changes.

**Question 17:** Is periodic automatic reconciliation acceptable as a backup to webhook delivery, while webhooks remain the normal realtime path?

Decision: yes.

Required behavior:

- Webhook delivery remains the primary realtime path.
- A central time-driven Apps Script trigger periodically fetches persisted state for active registrations.
- Reconciliation compares each mapped match's persisted `updatedAt` and final state with the last applied registry state.
- Apply only missing or newer states.
- Use the same topology fingerprint, mapped-cell validation, overwrite policy, reopen clearing, audit logging, and suspension rules as webhook processing.
- Webhook and reconciliation execution share a central lock and idempotency ledger.
- Reconciliation does not repair mappings or resume suspended registrations automatically.

Status: reconciliation and ten-minute interval decided.

#### Branch 2K: Reconciliation interval

More frequent checks reduce recovery delay but consume more Apps Script URL Fetch, Spreadsheet, and execution quota as the number of active events grows.

Recommendation: reconcile every five minutes in the first release. This keeps missed-score recovery reasonably prompt without turning polling into the primary delivery mechanism. Process registrations in bounded batches and continue from a cursor if one execution cannot cover all active events.

**Question 18:** Is a five-minute automatic reconciliation interval acceptable?

Decision: reconcile every ten minutes.

Required behavior:

- Install one central ten-minute time-driven trigger, not a trigger per tracker.
- Process active registrations in bounded batches.
- Persist a cursor so a later execution continues if the time budget is reached.
- Avoid fetching or opening a tracker when its registration state proves no work is due.
- Monitor quota and execution duration before increasing rollout volume.

Status: decided.

#### Branch 2L: Operator-visible status and alerts

The integration needs to communicate successful connection, last sync, manual-overwrite warnings, webhook/reconciliation failures, and topology suspension. Background webhook executions cannot rely on transient spreadsheet toasts.

Recommended first-release surfaces:

- Central durable audit/registry for every delivery and state change.
- A hidden `_Live Scoring` system sheet in each generated tracker containing connection ID, event code, topology fingerprint, status, last successful sync, last error, and mapping revision.
- A Pool Tracker menu action that displays current status from the hidden sheet without exposing secrets.
- Email the original connector and designated integration administrators when synchronization is suspended or repeatedly failing.
- Manual-overwrite conflicts are visible in status/audit but do not send an email for every individual score correction unless failures persist.

**Question 19:** Is a hidden system sheet plus a status dialog and email for suspension/repeated failure acceptable, or do you want synchronization status visible directly on an existing tracker tab?

Decision: the recommended hidden system sheet, status dialog, and targeted email alerts are acceptable.

Required behavior:

- Create and hide `_Live Scoring` only after setup confirmation.
- Store no webhook, registration, or administrative secrets in the tracker.
- Provide a Pool Tracker menu action that displays connection state, event, last successful sync, last error, suspension reason, and mapping revision.
- Email the original connector and designated integration administrators on suspension or repeated failure.
- Record manual-overwrite warnings in status/audit without sending an email for every corrected score.

Status: decided.

#### Branch 2M: Approved template identity and versioning

Connect must distinguish an approved fresh master copy from an outdated, modified, or unrelated spreadsheet.

Recommended validation uses both:

1. A non-visible spreadsheet developer-metadata marker such as `CHRVA_POOL_TRACKER_TEMPLATE_VERSION=1` included in the approved master and copied with it.
2. A structural fingerprint for required tabs, sentinel labels/formulas, match-row layouts, and protected formula regions for that version.

The version marker alone is insufficient because it can survive later edits. The structural fingerprint alone is difficult to evolve safely without an explicit version.

**Question 20:** May we add a non-visible template-version metadata marker to the master Pool Tracker and require both that marker and a matching structural fingerprint during Connect?

Decision: yes.

Required behavior:

- Add a non-visible template-version developer-metadata marker to the approved master Pool Tracker.
- Maintain version-specific structural fingerprints in central Apps Script source/configuration.
- Validate both marker and fingerprint before generating the setup preview.
- Treat missing, unknown, or mismatched versions as a blocking error.
- Do not automatically upgrade or repair an outdated copy in the first release.
- Never infer approval solely from spreadsheet title, folder, or presence of similarly named tabs.

Status: decided.

#### Branch 2N: Cleanup of unused template tabs

The fresh master contains all supported template tabs. The TD currently deletes unused templates manually.

Recommendation: after explicit setup confirmation, Connect should delete unused templates and retain only:

- `Teams`.
- Generated/renamed division and pool tabs required by the event.
- The hidden `_Live Scoring` system sheet.

The preview must list each retained, copied, renamed, and deleted tab. No deletion occurs during Preview.

**Question 21:** Should confirmed Connect automatically delete every unused template tab?

Decision: yes.

Required behavior:

- Preview lists every retained, copied, renamed, and deleted tab.
- No tab changes occur during Preview.
- Confirmed Connect retains `Teams`, required generated/renamed tournament tabs, and hidden `_Live Scoring` only.
- Delete unused template tabs only after all setup validation passes and the user confirms.
- If setup fails after mutation begins, record the failure and instruct the TD to discard the copy and restart from a fresh master copy.

Status: decided.

#### Branch 2O: Player roster population during Connect

Live Scoring pool teams contain stable team IDs/seeds and names but do not contain player/member rosters. Existing Pool Tracker Apps Script can match generated team names against Roster DB and populate player references such as `ID--Name` with operator confirmation.

Options:

1. Connect populates team/division structure only; the TD runs the existing **Populate Teams sheet** roster workflow afterward.
2. Connect also runs Roster DB matching and roster confirmation as part of one setup wizard.
3. Connect populates known unambiguous Roster DB matches automatically and leaves unresolved rosters for the existing workflow.

Recommendation for the first release: option 1. Score synchronization requires team and match mappings, not player rosters. Keeping roster recovery separate reduces scope and preserves the existing confirmation behavior. Connect must still populate the team names and division-tab associations needed by that workflow.

**Question 22:** Should first-release Connect stop after populating teams/divisions and leave player roster population to the existing Pool Tracker action?

Decision: yes, with a hard domain boundary.

- Live Scoring has nothing to do with rosters or member IDs.
- Connect populates only team identity/name, division/pool structure, schedules, work assignments, score mappings, and synchronization metadata.
- Connect does not read or write Roster DB.
- Connect does not read, infer, validate, or populate player names, member IDs, gender, staff, clubs, or contacts.
- Existing Pool Tracker and Regional Standings roster workflows remain separate.

Status: decided.

#### Branch 2P: Supported sets per match

Live Scoring currently permits `gamesPerMatch` from 1 through 5. Existing Pool Tracker layouts provide score columns for Set 1, Set 2, and Set 3 only.

The first release must not truncate set data or add new tracker columns because the Pool Tracker layout is a hard compatibility constraint.

Recommendation:

- Support Live Scoring pools configured for 1, 2, or 3 sets per match.
- Leave unused tracker set columns blank.
- Reject Connect when any pool uses 4 or 5 sets per match, identifying the incompatible pool in Preview.
- Do not silently write only the first three sets.

**Question 23:** Should Connect reject any event containing a pool configured for more than three sets per match?

Decision: yes.

- Connect supports one, two, or three sets per match.
- Leave unused tracker set columns blank.
- Reject the entire connection preview if any pool has more than three sets.
- Identify every incompatible pool and configured set count in the error.
- Never truncate set data or expand the existing tracker layout automatically.

Status: decided.

#### Branch 2Q: Team ordering within generated pool sections

Tracker templates use structural team slots such as `A-1`, `A-2`, `B-1`, and so on. Live Scoring pools use stable team records with numeric seeds.

Recommendation:

- Assign Live Scoring teams to tracker pool slots in ascending pool seed order.
- For an internal Pool A, seed 1 maps to `A-1`, seed 2 to `A-2`, etc.; equivalent behavior applies to Pool B/C and single-pool templates.
- Generate the match schedule from stable Live Scoring match IDs and participant seeds rather than relying on display names.
- Show every seed-to-slot assignment in Preview.
- Reject duplicate, missing, or out-of-range seeds.

**Question 24:** Should ascending Live Scoring pool seed determine the generated tracker slot order?

Decision: yes.

- Sort teams within each Live Scoring pool by ascending seed.
- Assign the ordered teams to tracker pool slots in order.
- Use stable team IDs and seeds for mapping; names are display values only.
- Preview every team ID/name/seed to tracker-slot assignment.
- Reject duplicate, missing, non-integer, or out-of-range seeds.

Status: decided.

#### Branch 2R: Ordering multiple pools within a combined template

When two or three same-division pools use one combined template, Connect must decide which Live Scoring pool becomes tracker Pool A, Pool B, and Pool C.

Recommendation:

- Preserve the order in which the pools appear in the persisted Live Scoring event for that category/division.
- First pool maps to Pool A, second to Pool B, and third to Pool C.
- Preview pool ID, title, court(s), and resulting A/B/C assignment.
- Store the stable pool ID mapping so later title changes do not alter routing.
- Treat a later pool reorder as a topology change that suspends synchronization, consistent with the existing decision.

**Question 25:** Should Live Scoring's displayed/persisted pool order determine Pool A/B/C assignment in combined tracker templates?

Decision: yes.

- Preserve persisted Live Scoring pool order within each category/division group.
- Map first/second/third pools to tracker Pool A/B/C.
- Preview pool ID, title, courts, and A/B/C assignment.
- Persist stable pool IDs after confirmation; do not remap from later display-name changes.
- Treat later pool reordering as a topology change and suspend synchronization.

Status: decided.

#### Branch 2S: Completed-event reconciliation lifecycle

Running ten-minute reconciliation forever for completed tournaments wastes Apps Script quota. Stopping as soon as the last match is final weakens recovery for late corrections and missed reopen webhooks.

Recommended lifecycle:

- Reconcile every ten minutes while any mapped pool-play match is not final.
- Continue every ten minutes for 24 hours after all mapped matches become final.
- Reconcile completed registrations once daily for the next 30 days.
- After 30 days, mark the registration archived and stop scheduled reconciliation.
- Keep the mapping and audit history.
- A valid newer webhook for an archived registration may reactivate it if the topology fingerprint still matches.
- A topology mismatch remains suspended and cannot reactivate automatically.

**Question 26:** Is this 24-hour active plus 30-day daily reconciliation lifecycle acceptable for completed tournaments?

Decision: use the proposed active period but shorten daily reconciliation to three days, and add explicit termination.

Completed-event lifecycle:

- Reconcile every ten minutes while any mapped pool-play match is not final.
- Continue every ten minutes for 24 hours after all mapped pool-play matches become final.
- Reconcile once daily for the next three days.
- Then archive scheduled reconciliation automatically if the TD did not terminate manually.
- Preserve mapping and audit history after termination or automatic archival.
- A valid newer webhook may reactivate an automatically archived registration when topology still matches.
- A manually terminated registration does not reactivate automatically and ignores later score webhooks.

Terminate Connection behavior:

- Available from the Pool Tracker menu after the tournament concludes.
- Shows event/tracker identity and requires explicit confirmation.
- Stops webhook writes and scheduled reconciliation for that registration.
- Does not clear scores, delete tabs, remove metadata, or erase audit history.
- Records actor, timestamp, final connection state, and reason where supplied.
- First release provides no Resume action; reconnecting requires the defined fresh-copy/transfer process.

**Question 27:** May any signed-in CHRVA user with edit access to the connected tracker terminate it, or should termination remain limited to the original connector and designated integration administrators?

Recommendation: keep termination authority consistent with disconnect/transfer authority: original connector plus designated integration admins.

Decision:

- Only the original connector and designated integration administrators may terminate a connection.
- Ordinary CHRVA tracker editors may view status but may not terminate, disconnect, or transfer.
- Apply the same central authorization helper to terminate, disconnect, and transfer operations.

Status: decided.

#### Branch 2T: Central registry storage

Central Script Properties are suitable for small secrets and configuration, but not for an expanding registry, full match mappings, idempotency state, and append-only audit history.

Recommended storage:

- A dedicated central Google Sheet stored in an admin-controlled CHRVA Shared Drive location, separate from the Pool Tracker template and tournament folders.
- `Registrations`: event code, tracker spreadsheet ID, owner, state, topology fingerprint, template/mapping version, lifecycle timestamps.
- `PoolMappings`: event/pool IDs to tracker sheet ID/name/internal pool key.
- `MatchMappings`: event/pool/match IDs to exact set-score cell coordinates and last applied state.
- `Deliveries`: message ID, source, received/applied timestamps, result, error, and retry/reconciliation details.
- `Audit`: connection, transfer, termination, suspension, overwrite, clear, and administrative actions.
- `Admins`: designated CHRVA integration administrators.
- Secrets remain in Script Properties, never in registry cells.

The registry workbook is operational infrastructure, not a Pool Tracker, and should not be broadly editable by ordinary CHRVA members.

**Question 28:** Is a dedicated admin-only central Google Sheet acceptable for registry, mappings, delivery state, and audit history?

Decision: yes.

Required behavior:

- Use a dedicated admin-only central Google Sheet for operational registry data.
- Keep it separate from the Pool Tracker master and tournament folders.
- Restrict edit access to the central deployment identity and designated integration administrators.
- Treat registry headers and schema version as validated infrastructure.
- Use append-only audit/delivery records where practical; state tables may be updated by stable registration/mapping IDs.
- Keep webhook and administrative secrets in Script Properties only.
- Back up or export registry state before schema migrations.

Status: decided.

#### Branch 2U: Initial category scope and pilot

The connection protocol can be category-neutral because it maps Live Scoring event/pool/match IDs to tracker templates and cells. Mens, Womens, and RevCo still produce a larger test matrix because they may use different pool formats, naming, and later standings workflows.

Options:

1. Implement support for Mens, Womens, and RevCo in the first release, but enable the first real tournament as a controlled pilot.
2. Limit the implementation itself to one category first, then expand the code.

Recommendation: implement the first release category-neutral for Mens, Womens, and RevCo, then validate deployment on one controlled tournament before enabling additional live events. Do not couple score synchronization to the deferred Regional Standings importers.

**Question 29:** Should first-release code support Mens, Womens, and RevCo pools, with one controlled tournament used as the deployment pilot?

Decision: yes.

- Implement category-neutral score synchronization for Mens, Womens, and RevCo pools.
- Do not couple connection behavior to Sixes or RevCo Regional Standings schemas.
- Use one controlled tournament as the initial live deployment pilot.
- Expand to additional tournaments only after setup, finalization, reopen, conflict, reconciliation, suspension, termination, and audit scenarios pass in the pilot.

Status: decided.

#### Branch 2V: Single authoritative match publisher

Current behavior publishes a successfully persisted pool match twice:

- The server publishes `match-updated` after the event write succeeds.
- The browser publishes another `match-updated` after its API request returns.

Filtering for the inner `clientId: server` avoids applying the browser copy, but Ably still invokes the webhook for both and the duplicate path complicates reasoning about persistence and ordering.

Recommendation:

- Make the server the sole publisher of persisted pool-match updates.
- Remove the browser's post-persistence `publishMatch` call.
- Continue consuming the same existing `match-updated` message; do not add a separate final-only message.
- Add an integration schema version to the existing payload.
- Use event code, pool ID, match ID, and persisted `match.updatedAt` as the semantic state key.
- Use only persisted `match.updatedAt` to decide whether match state is older, equal, or newer.
- Retain the Ably message ID for audit and delivery diagnostics, but never use it to order match state.

**Question 30:** Should we remove the browser's duplicate pool-match publication and make the server the single authoritative publisher?

Decision: yes.

- Remove browser-side `publishMatch` calls after successful match persistence.
- Remove the unused browser realtime `publishMatch` method.
- Keep the server publication that occurs after persistence succeeds.
- Do not add a separate final-only publication.
- Treat the server-published `match-updated` event as the authoritative integration message.

Status: decided and implemented locally; verification required before deployment.

Message contract decision:

- The authoritative server `match-updated` payload includes `schemaVersion: 1`.
- Apps Script rejects missing or unsupported schema versions and records the delivery failure without writing tracker cells.
- Future incompatible payload changes require a new schema version.
- Additive backward-compatible fields may retain the current version when existing field meaning is unchanged.

Implementation verification:

- Added `schemaVersion: 1` to the authoritative server `match-updated` payload.
- Added optional schema-version typing for realtime snapshots so existing non-integration messages remain compatible.
- Frontend lint/build, server syntax validation, and diff checks passed locally.

#### Branch 2W: Reading hidden pools during Connect

Current Live Scoring GET behavior:

- `GET /api/scoring/events/:code` without admin credentials returns `publicEvent(event)`.
- `publicEvent` removes hidden pools and unpublished playoffs.
- Supplying the global Live Scoring admin password returns the full event.
- The design already rejects sending or storing that admin password in Apps Script.

Therefore an event ID alone can generate a complete tracker only when every pool that belongs in the tracker is already published/unhidden.

Options:

1. Require all pool-play pools to be published before Connect and use the existing public event endpoint.
2. Add a dedicated read-only integration endpoint/credential that exposes full pool setup to the central Apps Script without granting scoring-admin access.
3. Add a one-time pairing/export token generated from Live Scoring admin UI, which adds setup UI and server state.

Recommendation for the first release: require every pool to be published before Connect. Validate the returned event and make the requirement explicit in the Connect dialog. If pre-publication tracker generation is required later, add a narrowly scoped read-only integration credential rather than reuse the admin password.

**Question 31:** Can we require all tournament pools to be published in Live Scoring before the TD runs Connect?

Decision: yes; this is a hard prerequisite.

- Every pool-play pool and match schedule intended for the Pool Tracker must be published before Connect.
- Connect uses published persisted Live Scoring state as the setup source of truth.
- Hidden/unpublished pools are not eligible for partial tracker generation.
- Publishing after Connect is not a supported way to add another pool; that is a topology change and suspends the registration.

First-release limitation:

- The current public event response removes hidden pools entirely.
- Apps Script cannot distinguish “all pools are published” from “some pools were omitted.”
- Do not add a publication-completeness field or another integration endpoint in the first release.
- Connect generates the tracker from the pools visible in the public event response.
- The Connect preview must list the pools it found so the TD can catch an omission before confirming.
- If the TD connects while a pool is unpublished, that pool will be missing from the tracker. The supported recovery is to publish the missing pool, discard the incomplete tracker, make a structurally fresh tracker copy, and run Connect again.
- The incomplete connected tracker is not repaired or expanded in place.

**Question 32:** May the public event response expose this boolean completeness indicator so Apps Script can enforce the publication prerequisite?

Decision: no. Accept the detection limitation and fresh-copy recovery procedure for the first release.

Status: publication policy and first-release failure handling decided.

### Branch 2X: Initial score backfill

The tracker may be connected after pool play has already started. Waiting only for future `match-updated` publications would leave previously finalized matches blank until they happened to be edited or reconciliation later found them.

**Question 33:** When Connect runs, should it immediately backfill scores for pool-play matches that were already finalized before the tracker was connected?

Decision: yes.

- Connect reads the current persisted public event state after validating and mapping the tracker.
- It writes every already-finalized pool-play match into its mapped score cells before activating the registration.
- Non-final matches remain blank.
- The backfill uses the same validation, overwrite, audit, idempotency, and topology rules as webhook and scheduled reconciliation writes.
- Future webhook delivery starts from the recorded backfill state so duplicate snapshots are harmless.

Status: initial backfill and activation failure behavior decided.

### Branch 2Y: Connection activation boundary

**Question 34:** Should the registration become active only after tracker generation, mapping, and the entire initial backfill succeed?

Decision: yes.

- The central registry creates the registration in a non-active setup state.
- The registration becomes active only after template validation, preview confirmation, tracker generation, topology mapping, initial finalized-match backfill, and post-write verification all succeed.
- Webhook and scheduled reconciliation handlers ignore a registration that has not reached active state.
- Any setup or backfill failure is audited and leaves the registration inactive.
- Because first release has no Repair action, the supported recovery is to discard the partially modified tracker and run Connect with another structurally fresh copy.
- A failed attempt must not reserve the Live Scoring event as its active tracker; retrying with a fresh copy remains possible.

Status: activation boundary and setup-failure recovery decided.

### Branch 2Z: Match update ordering

**Question 35:** Should each persisted match carry a monotonically increasing revision number so Apps Script can order final, reopen, correction, and re-final messages?

Decision: no; use the existing persisted `match.updatedAt` value.

- Apps Script stores the last applied `updatedAt` for every mapped match.
- An update with an older timestamp is ignored as stale; an equal timestamp is treated as a duplicate.
- A newer timestamp is authoritative and is processed according to the final/reopen rules.
- Do not add a match revision or sequence field in the first release.
- Accepted risk: two distinct updates to the same match could theoretically receive the same millisecond timestamp, causing the second to be treated as a duplicate. The TD accepts this as too unlikely to justify additional contract state.
- Scheduled reconciliation uses the same `updatedAt` ordering rule and therefore does not resolve a true equal-timestamp collision.

Status: match ordering and accepted timestamp-collision risk decided.

### Branch 2AA: Webhook acknowledgement boundary

**Question 36:** If a valid webhook is received but writing to the tracker fails temporarily, should the receiver return success after durably recording the failed delivery and let scheduled reconciliation repair it?

Decision: yes.

- Validate the webhook secret, message schema version, server authorship, event/pool/match identity, and active registration before accepting the delivery.
- Durably record the receipt and its persisted `match.updatedAt` in the central delivery registry before treating it as acknowledged.
- Attempt the mapped tracker write during the same invocation when practical.
- If the tracker write fails after durable receipt, record the error and return webhook success; the ten-minute reconciliation process retries from persisted Live Scoring state.
- Return a non-success response only when authentication or payload validation fails, or when the receiver cannot durably record an otherwise valid receipt.
- Never acknowledge first and rely only on in-memory state.
- The acknowledgement does not advance the match's last-applied `updatedAt`; only a verified successful tracker write does that.

Status: webhook acknowledgement and transient-write recovery decided.

### Branch 2AB: Failure and recovery notifications

**Question 37:** When should failure and recovery emails be sent?

Decision: use the recommended thresholds.

- Email the original connector and designated integration administrators immediately when synchronization is suspended for a structural, authorization, or validation failure.
- For transient tracker, Apps Script, or upstream API failures, email after three consecutive failed ten-minute reconciliation attempts, approximately thirty minutes.
- Send one recovery email when a previously alerted registration synchronizes successfully again.
- Suppress repeated email for the same unresolved failure condition.
- A materially different failure condition may generate a new alert.
- Store alert state and timestamps in the central registry so separate webhook and reconciliation invocations share the same suppression state.

Status: notification thresholds, recipients, recovery notice, and deduplication decided.

### Branch 2AC: Registry retention

**Question 38:** How long should the central registry retain delivery and audit records after a connection is terminated or automatically archived?

Decision: use the recommended retention policy.

- Retain detailed delivery records for ninety days after termination or automatic archival.
- Retain the registration, mappings, and summarized audit history for one year after termination or automatic archival.
- Run cleanup as a bounded scheduled maintenance task so it cannot consume the synchronization execution budget.
- Retention cleanup affects only the central registry; it never deletes or changes tracker scores, tabs, metadata, or the tracker-local status record.
- Rotate or purge webhook secrets independently when no active configuration needs them; secrets are never retained in delivery or audit rows.
- Record cleanup counts and failures in the central operational audit.

Status: registry retention and cleanup boundaries decided.

### Branch 2AD: Connect preview and confirmation

**Question 39:** Should Connect require one explicit final confirmation after showing a complete preview?

Decision: yes.

The preview must show:

- Live Scoring event code and event name.
- Every discovered category/division, pool, and seeded team.
- Every tab that will be generated, retained, renamed, or deleted.
- Every Live Scoring pool-to-tracker-tab assignment.
- Total mapped pool-play match count and the finalized matches that will be backfilled.
- Validation errors, unsupported configuration, and non-blocking warnings.
- A generic warning that the public response cannot reveal omitted unpublished pools and that discovering one after Connect requires a structurally fresh tracker copy.

Confirmation behavior:

- Any validation error disables Connect.
- Non-blocking warnings require explicit acknowledgement but do not prevent Connect.
- No tracker mutation or central registration is created during preview.
- One explicit final confirmation starts generation and setup.

Status: Connect preview contents and confirmation boundary decided.

### Branch 2AE: Replacing an event's tracker

**Question 40:** If the event is already connected to an active or automatically archived tracker, should Connect reject a new tracker?

Decision: yes.

- One Live Scoring event may have at most one owning tracker registration, including active and automatically archived registrations.
- Connect rejects a fresh tracker when the event is already owned and identifies that an existing connection must be terminated first without disclosing tracker details to an unauthorized user.
- The original connector or a designated integration administrator must explicitly terminate the old connection.
- After termination, a structurally fresh tracker may connect to the event.
- A manually terminated registration never receives writes and cannot reactivate.
- The old registration, mappings, tracker data, and audit history remain retained under the established retention policy.
- This terminate-then-connect sequence is the first-release transfer workflow; there is no automatic transfer or dual-write period.

Status: event ownership collision and tracker replacement workflow decided.

### Branch 2AF: Separate operator and webhook deployments

**Question 41:** Should the standalone central Apps Script project expose separate versioned deployment URLs for CHRVA operator actions and the anonymous Ably webhook?

Decision: yes.

Operator deployment:

- Access is restricted to the deployer's CHRVA Google Workspace domain.
- It executes as the deployment identity so it can edit the protected central registry and connected tracker files.
- It obtains the active user's email from the Google session, requires a non-blank identity in the configured CHRVA Workspace domain, and fails closed when identity is unavailable. The local implementation defaults this setting to `chrvavb.org`, matching the connected CHRVA account, and exposes it as the `ALLOWED_WORKSPACE_DOMAIN` Script Property.
- Connect, status, termination, and designated administrator actions are available only through this deployment and their established authorization rules.

Webhook deployment:

- Anonymous access is enabled only because Ably cannot sign into Google.
- It executes as the deployment identity and requires the high-entropy webhook secret.
- It accepts only the strict webhook receiver operation and cannot invoke operator actions.
- Its public `doGet` and any unrecognized request are rejected; it does not expose the operator UI.

Shared deployment rules:

- Both URLs are versioned deployments of the same reviewed central project version.
- Deployment URLs and roles are explicit configuration, never inferred from request data.
- Releasing an update advances both deployments to the same tested script version.
- The anonymous deployment does not weaken the authorization checks on the domain-restricted deployment.

Status: deployment trust boundaries and operator identity failure behavior decided.

### Branch 2AG: Production deployment ownership

**Question 42:** Should a dedicated CHRVA automation account own and deploy the production Apps Script project and both web-app deployments?

Decision: no. Use the TD/maintainer's existing CHRVA account for all production ownership and execution.

- The designated maintainer's CHRVA account owns the standalone project and creates both versioned deployments and all scheduled triggers.
- Runtime access to the registry and tracker files is through that account's authority.
- Do not create a dedicated automation account for the first release.
- Accepted operational risk: removing, disabling, or deleting that account can stop webhook processing, reconciliation, email, maintenance, and operator actions.
- Accepted continuity policy: the integration is not required to survive that account's removal; the owner explicitly expects this work to leave with the account.
- This decision does not relax the original-connector and designated-admin authorization rules for user-facing actions.

Status: production owner and accepted account-lifecycle dependency decided.

### Branch 2AH: Launching Connect from a tracker copy

**Question 43:** Should the copied tracker's `Connect Live Scoring` menu action open the domain-restricted central operator web app in a new browser tab, passing only the tracker spreadsheet ID?

Decision: yes.

- The approved master tracker contains minimal bound menu code that opens the central operator deployment with its own spreadsheet ID as routing input.
- The spreadsheet ID is not a credential and may be visible in the URL.
- The bound script does not hold the webhook secret, registry credentials, mapping logic, or privileged central operations.
- The central operator app independently verifies the signed-in CHRVA identity, spreadsheet existence, Shared Drive ID, deployment-account edit access, approved template marker and fingerprint, structurally fresh state, and absence of an existing connection.
- A caller-supplied spreadsheet ID never proves authorization or eligibility.
- The central app rejects a spreadsheet that does not match every validation even when its ID was launched from the menu.

Status: tracker-to-operator-app handoff and validation ownership decided.

### Branch 2AI: Filtering in-progress match updates

**Question 44:** Should the receiver discard ordinary in-progress score messages instead of storing every point change?

Decision: yes.

After webhook authentication and basic schema validation:

- A `match.final: true` state is actionable and is durably recorded before its tracker write is acknowledged.
- A `match.final: false` state is actionable only when the registry shows that a final state for that mapped match was previously applied; it is durably recorded and clears the mapped score cells under the reopen policy.
- A `match.final: false` state for a match with no previously applied final is acknowledged as a no-op without creating a detailed delivery row.
- No in-progress point-by-point value is written to the Pool Tracker.
- No-op counts may be retained as aggregate operational metrics, but their payloads are not retained as deliveries.
- Authentication, unsupported schema, unknown event/pool/match identity, and malformed payload failures are not silently classified as no-ops.

Status: actionable message filter and delivery-ledger boundary decided.

### Branch 2AJ: Server validation of final-match consistency

Current behavior:

- The scoring UI permits marking a match final only after every configured game is final.
- The server sanitizes the submitted match but does not independently enforce that every game is final before accepting `match.final: true`.

**Question 45:** Should the Live Scoring server reject a final match state containing unfinished games, with Apps Script also treating such a message as invalid?

Decision: no; this hardening is considered unnecessary for the first release.

- Do not add server-side final/game consistency validation as part of this integration.
- Rely on the existing scoring UI workflow to produce valid finalized matches.
- Accepted risk: a malformed or direct API request could persist and publish `match.final: true` with one or more unfinished games.
- This acceptance does not weaken authentication, schema-version, identity, numeric score, or mapping validation in the central receiver.

Status: server final-consistency hardening rejected with the direct-API risk accepted.

### Branch 2AK: Realtime payload validation and forward compatibility

**Question 46:** Should the Apps Script receiver validate only the fields it needs and allow unknown additional fields?

Decision: yes.

Required fields for an actionable `match-updated` message:

- Supported `schemaVersion`.
- Server author marker.
- Live Scoring event code.
- Message kind `match-updated`.
- Stable pool ID.
- Stable match ID.
- Persisted `match.updatedAt`, which is the sole state-ordering value.
- Boolean `match.final`.
- Team A and Team B seeds matching the stored match mapping.
- The configured number of game entries, with finite non-negative integer scores and boolean game-final state.

Validation behavior:

- Reject a missing, malformed, or unsupported required field before any tracker write.
- Treat changed pool, match, or team-seed identity as a topology mismatch and suspend under the established rules.
- Ignore unknown additional fields so additive Live Scoring changes do not break synchronization.
- Do not use the publication envelope's `updatedAt` for match ordering.
- Team names, court labels, work assignments, and other descriptive fields are not runtime routing identity.

Status: required realtime fields, additive compatibility, and identity validation decided.

### Branch 2AL: Testing and pilot ownership

**Question 47:** Should production activation require a full synthetic end-to-end test before the controlled tournament pilot?

Initial decision: require a deployed synthetic end-to-end test before a controlled tournament pilot.

Superseding decision: testing and controlled-pilot planning are owned by the maintainer and are outside this integration implementation design.

- Do not block coding or define the maintainer's rollout procedure in this plan.
- Implementation still requires proportionate local automated checks and syntax/build verification.
- Deployment, live end-to-end validation, pilot selection, operational score verification, and production rollout are handled separately by the maintainer.

Status: rollout and pilot procedure removed from implementation scope at the maintainer's direction.

### Branch 3: Mapping

Mapping topics resolved in the decisions below:

- Is mapping generated from tracker structure, imported from the tracker, or confirmed manually?
- What stable identifiers are written into developer metadata or a hidden configuration sheet?
- Are pools mapped by division/tab, stable pool ID, court, or an explicit selection?
- Are matches mapped by schedule position, teams, match number, or explicit match ID?
- How are template versions detected?

### Branch 4: Event contract

Event-contract topics resolved in the decisions below:

- Use the existing `match-updated` message unless later reliability or compatibility requirements prove that a dedicated integration event is necessary.
- Filter for server-authored messages and inspect `match.final` in Apps Script.
- What exact fields are included?
- Does the event carry set scores, match score, team names, stable team IDs, seeds, and mapping revision?
- Semantic state identity is event code, pool ID, match ID, and persisted `match.updatedAt`; equal `match.updatedAt` is a duplicate.
- Ably message ID identifies a transport delivery for diagnostics only and does not participate in state ordering.
- How are schema versions handled?

### Branch 5: Corrections and source of truth

Correction and source-of-truth topics resolved in the decisions below:

- What happens when a final match is reopened?
- Should reopening clear tracker scores, mark them provisional, or leave them until re-finalized?
- Should a correction overwrite manually changed tracker cells?
- Which system wins when values disagree?
- Is an operator confirmation required for destructive correction?

### Branch 6: Reliability and recovery

Reliability and recovery topics resolved in the decisions below:

- Retry schedule and maximum retry age.
- Durable delivery/outbox storage.
- Dead-letter and manual replay behavior.
- Audit-log location and retention.
- Visible sync status in the sheet and Live Scoring admin UI.
- Reconciliation command for rebuilding tracker scores from persisted event state.

### Branch 7: Scope and rollout

Scope and rollout topics resolved below or explicitly assigned to the maintainer:

- Pool play only or playoffs too?
- 6s first, RevCo first, or a template-neutral protocol?
- One controlled pilot workbook or immediate multi-workbook support?
- Required test fixtures, staging event, and rollback plan.

## Decisions

### 2026-12-02 — Apps Script owns tracker writes

- Accepted: tracker-side Apps Script owns Google Sheet updates.
- Accepted: Live Scoring remains a message publisher and does not receive Google credentials or tracker layout logic.
- Preferred: reuse the existing `match-updated` publication.
- Rejected: Live Scoring writing through the Google Sheets API.
- Rejected: Apps Script timed polling as the primary delivery mechanism.

### 2026-12-02 — One central Apps Script receiver

- Accepted: one centrally deployed Apps Script receiver handles all registered trackers.
- Rejected: deploying a separate webhook receiver and Ably rule for every tournament tracker.
- Accepted: the central receiver will be a standalone Apps Script project.
- Rejected: binding central production infrastructure to the original Pool Tracker template.

### 2026-12-02 — Trackers self-register

- Accepted direction: copied trackers register; no source code, deployment, or Ably rule is modified per tournament.
- Proposed identity: event code plus stable Live Scoring pool and match IDs map to spreadsheet ID, tracker tab, and score cells.
- Resolved: CHRVA identity and role authorization, mandatory mapping preview/confirmation, and exactly one owning tracker per event.

### 2026-12-02 — One tracker per event

- Accepted: an event has exactly one active tracker registration.
- Accepted: that tracker may contain multiple Mens and Womens division tabs.
- Required: reject accidental second registrations and provide an explicit disconnect or transfer flow.
- Corrected: one tracker division tab may contain multiple internal pools.

### 2026-12-02 — Original tracker-flow restriction superseded

- Preserved: the TD makes a structurally fresh copy of the approved master tracker before Connect.
- Superseded: the TD no longer manually deletes, duplicates, renames, or populates tournament tabs before connecting.
- Connect previews and then performs those setup operations from persisted Live Scoring state.
- Retained routing key: spreadsheet plus tab plus internal pool section plus stable mapped match.

### 2026-12-02 — Live Scoring configures the tracker

- Accepted direction: the TD completes event and pool setup in Live Scoring first.
- Accepted direction: the TD then copies the master Pool Tracker and enters the Live Scoring event ID/code.
- Accepted direction: Apps Script previews, creates, renames, populates, maps, and registers the tracker from the persisted Live Scoring event.
- Required: no per-tournament source-code, deployment, or Ably changes.
- Required: preview exact mappings and workbook changes before applying them.
- Required: select templates from exact pool-size patterns, not total team count.
- Resolved: use separate generated single-pool tabs when no exact combined template matches.

### 2026-12-02 — Use separate tabs for unmatched multi-pool layouts

- Accepted: prefer an exact existing combined template when available.
- Accepted: otherwise create one tab per pool from the matching single-pool template.
- Required: each generated tab receives stable pool mapping metadata.
- Required: reject only pool sizes or schedules that no existing template represents.
- Resolved: use `Division - Pool A/B/C` visible names and store canonical division metadata; defer aggregate regional importer changes.

### 2026-12-02 — Generated separate-tab naming

- Accepted: use names such as `Womens BB - Pool A`, `Womens BB - Pool B`, and `Womens BB - Pool C`.
- Required: visible names are labels only; canonical identity comes from stored metadata.

### 2026-12-02 — Live Scoring is the schedule source of truth

- Accepted: schedule differences should be exceptional.
- Accepted: when a difference exists, the generated tracker mirrors Live Scoring.
- Required: preview formula/value replacements before applying them.
- Required: preserve unrelated standings and playoff formulas.

### 2026-12-02 — CHRVA Workspace connection authorization

- Accepted: only signed-in CHRVA Workspace users may connect trackers.
- Rejected: personal Google accounts managing connections.
- Required: record the connecting Workspace identity for audit.
- Required: do not send the Live Scoring admin password through Apps Script.
- Proposed: separate domain-restricted connection management and webhook delivery deployments from the same central project.

### 2026-12-02 — Registration transfer authority

- Accepted: the original connector may disconnect or transfer its registration.
- Accepted: a centrally configured allowlist of designated CHRVA members may administer all registrations.
- Rejected: granting transfer authority to every tracker editor automatically.
- Required: audit all disconnects and transfers.

### 2026-12-02 — Required Shared Drive location

- Accepted: all connected tracker copies live under Shared Drive `0AHWrAO_N7aMQUk9PVA`, including arbitrary subfolders.
- Required: validate the file's actual Drive ID during Connect.
- Rejected: per-file sharing as the normal connection flow.
- Required: fail before setup if the central deployment identity lacks edit access.

### 2026-12-02 — Secret webhook URL

- Accepted for the initial implementation.
- Required: high-entropy secret, strict payload validation, idempotency, rotation, and no secret logging or propagation into trackers.
- Deferred hardening option: header-aware verifier service for cryptographic Ably signature validation.

### 2026-12-02 — Clear scores when a final is reopened

- Accepted: a newer `final: false` clears only that match's mapped score cells.
- Required: ignore duplicates and out-of-order older state.
- Required: audit cleared values and subsequent corrected re-finalization.

### 2026-12-02 — Live Scoring overwrites manual score conflicts

- Accepted: newer authoritative finals overwrite different manual values in mapped score cells.
- Required: preserve prior values in audit history and show a synchronization warning.
- Required: never overwrite cells outside the registered score mapping.

### 2026-12-02 — Pool-play synchronization only

- Accepted: initial synchronization covers pool-play matches only.
- Excluded: writing playoff bracket scores.
- Preserved: tracker playoff-participant formulas driven by synchronized pool standings.

### 2026-12-02 — Fresh-copy Connect only

- Accepted: first release includes Connect only.
- Required: Connect accepts only a structurally fresh approved master copy.
- Deferred: Reconnect/Repair.
- Recovery from setup failure or later structural change: start from another fresh copy.

### 2026-12-02 — Topology changes suspend synchronization

- Accepted: pool/team/schedule/match-identity changes invalidate the registration.
- Required: stop writes and audit the mismatch.
- Deferred: automatic remapping and repair.
- Recovery: fresh tracker plus authorized transfer.

### 2026-12-02 — Automatic reconciliation backup

- Accepted: webhook delivery is primary and scheduled reconciliation repairs missed deliveries.
- Required: shared idempotency, locking, topology validation, and audit behavior.
- Rejected: reconciliation silently repairing or resuming invalid mappings.

### 2026-12-02 — Ten-minute reconciliation

- Accepted: one central reconciliation trigger runs every ten minutes.
- Required: bounded batching, cursor continuation, and quota monitoring.

### 2026-12-02 — Hidden tracker status and targeted alerts

- Accepted: hidden `_Live Scoring` system sheet.
- Accepted: menu-driven status dialog.
- Accepted: email original connector and designated admins on suspension or repeated failure.
- Required: keep all secrets out of tracker copies.

### 2026-12-02 — Approved template version and fingerprint

- Accepted: add non-visible version metadata to the master.
- Required: validate both version marker and structural fingerprint.
- Rejected for first release: automatic template upgrade or repair.

### 2026-12-02 — Delete unused templates on Connect

- Accepted: confirmed Connect removes all unused template tabs.
- Required: preview the exact deletion list first.
- Retained: `Teams`, generated tournament tabs, and hidden `_Live Scoring`.

### 2026-12-02 — Rosters are outside Live Scoring integration

- Accepted hard boundary: no roster, member ID, player, gender, staff, club, or contact behavior.
- Preserved: existing independent roster workflows.

### 2026-12-02 — Reject more than three sets

- Accepted: Connect supports only one through three sets per match.
- Required: reject incompatible pools rather than truncating or changing the tracker layout.

### 2026-12-02 — Seed determines tracker team slots

- Accepted: ascending Live Scoring pool seed maps to ascending tracker slot.
- Required: preview and validate every seed-to-slot assignment.

### 2026-12-02 — Live Scoring pool order determines Pool A/B/C

- Accepted: persisted event pool order maps to combined tracker Pool A/B/C order.
- Required: store stable pool IDs and suspend on later reorder.

### 2026-12-02 — Completed-event lifecycle and termination

- Accepted: ten-minute reconciliation through 24 hours after completion.
- Accepted: daily reconciliation for three additional days, then automatic archival.
- Accepted: add explicit Terminate Connection action.
- Required: preserve scores, metadata, mappings, and audit history after termination.
- Required: manually terminated registrations do not reactivate automatically.
- Accepted: termination is limited to the original connector and designated integration administrators.

### 2026-12-02 — Dedicated central registry workbook

- Accepted: admin-only Google Sheet stores registrations, mappings, delivery state, audit history, and admin allowlist.
- Required: keep secrets in Script Properties.
- Required: version and validate the registry schema.

### 2026-12-02 — Category-neutral first release and controlled pilot

- Accepted: support Mens, Womens, and RevCo.
- Accepted: validate one controlled tournament before broader rollout.
- Required: keep score synchronization independent of deferred standings-import work.

### 2026-12-02 — Server is the sole match publisher

- Accepted: remove duplicate browser match publications.
- Retained: existing server `match-updated` publication after persistence.
- Rejected: adding a separate final-only message.

### 2026-12-02 — Versioned match message contract

- Accepted and implemented locally: authoritative match messages carry `schemaVersion: 1`.
- Required: Apps Script rejects unsupported versions before writing.

### 2026-12-02 — All pools must be published before Connect

- Accepted hard prerequisite: every pool and match schedule intended for the tracker is published first.
- The public event response remains unchanged and exposes only published pools.
- Accepted first-release limitation: the server does not expose whether hidden pools were omitted, so Connect cannot prove publication completeness.
- Required mitigation: the Connect preview lists every discovered pool for TD review before confirmation.
- Recovery from an omitted pool: publish it, discard the incomplete tracker, make a structurally fresh tracker copy, and connect again.
- Rejected: adding a publication-completeness field, exposing hidden pool contents, or repairing the incomplete tracker in place.

### 2026-12-02 — Connect backfills finalized matches

- Accepted: Connect immediately writes all already-finalized pool-play matches from persisted Live Scoring state.
- Required: finish validation and mapping before backfill, and use the same write and audit rules as realtime synchronization.
- Required: leave non-final matches blank and seed delivery state so later duplicate publications are idempotent.

### 2026-12-02 — Activate only after complete setup

- Accepted: a connection becomes active only after generation, mapping, full initial backfill, and verification succeed.
- Required: webhook and reconciliation processing ignore setup and failed registrations.
- Required: a failed attempt is audited but does not reserve the event, allowing a fresh tracker copy to retry.
- Recovery: discard the partially modified tracker; first release does not repair it.

### 2026-12-02 — `match.updatedAt` is the sole ordering value

- Accepted: persisted `match.updatedAt` alone determines whether state for a mapped match is older, equal, or newer.
- Required: store the last applied `match.updatedAt` separately for every mapped match.
- Required: treat equal timestamps as duplicate state and ignore older timestamps.
- Ably message IDs may be retained for audit and transport diagnostics but never order match state.
- Rejected: adding a match revision or sequence field.
- Accepted risk: two distinct updates to one match in the same timestamp millisecond cannot be distinguished and reconciliation will not repair that collision.

### 2026-12-02 — Acknowledge after durable receipt

- Accepted: a valid webhook may be acknowledged after its receipt is durably recorded even if the immediate tracker write fails.
- Required: only a verified successful tracker write advances the mapped match's last-applied `match.updatedAt`.
- Required: audit the write failure and let ten-minute reconciliation retry from persisted Live Scoring state.
- Return a non-success response for authentication or validation failure, or when durable receipt recording fails.

### 2026-12-02 — Alert after suspension or repeated failure

- Immediate email: structural, authorization, or validation suspension.
- Delayed email: three consecutive ten-minute transient reconciliation failures.
- Send one recovery email after a previously alerted registration succeeds.
- Suppress duplicate alerts for the same unresolved failure and persist suppression state centrally.

### 2026-12-02 — Registry retention

- Retain detailed delivery records for ninety days after termination or automatic archival.
- Retain registrations, mappings, and summarized audit history for one year.
- Cleanup runs as bounded scheduled maintenance and never modifies tracker contents.
- Secrets follow independent rotation and purge rules and never appear in delivery or audit rows.

### 2026-12-02 — Mandatory Connect preview

- Require a complete preview and one explicit confirmation before mutation.
- Show the event, discovered pools and teams, tab operations, mappings, match count, and initial backfill.
- Validation errors block Connect; warnings require acknowledgement.
- Include a generic unpublished-pool warning because hidden pools cannot be detected from the public response.

### 2026-12-02 — Terminate before replacing a tracker

- Active and automatically archived registrations retain exclusive ownership of their Live Scoring event.
- Connect rejects another tracker until the original connector or a designated administrator terminates the old registration.
- A fresh tracker may connect after termination; the terminated tracker never reactivates.
- First release has no automatic transfer or dual-write workflow.

### 2026-12-02 — Separate operator and webhook deployments

- Use two versioned deployment URLs from the same standalone Apps Script project and tested code version.
- Operator deployment is CHRVA-domain restricted, executes as the deployment identity, and rejects blank or non-CHRVA active-user identity.
- Webhook deployment permits anonymous Ably access but accepts only secret-authenticated webhook requests.
- Operator actions are unavailable from the anonymous deployment.

### 2026-12-02 — Maintainer account owns production

- Rejected: a dedicated CHRVA automation account for the first release.
- The designated maintainer's CHRVA account owns the project, deployments, triggers, and runtime authority.
- Accepted risk: disabling or removing that account can disable the entire integration.
- No operational continuity after that account's removal is required.

### 2026-12-02 — Tracker menu launches central Connect

- The approved master includes minimal bound code that opens the domain-restricted operator app in a new tab with the tracker spreadsheet ID.
- The ID is non-secret routing input, not authorization.
- The central app independently verifies user identity, Shared Drive membership, editability, template version and structure, freshness, and connection state.
- No secret or privileged central logic is stored in tracker copies.

### 2026-12-02 — Ignore ordinary in-progress updates

- Persist and process finalized states and reopen transitions only.
- A non-final state with no previously applied final is acknowledged as a no-op without a detailed delivery row.
- Point-by-point in-progress scores never enter the tracker.
- Invalid authentication, schema, or identity is never treated as a no-op.

### 2026-12-02 — Do not harden final-state consistency

- Rejected: adding server validation that requires every configured game to be final before accepting `match.final: true`.
- Rely on the scoring UI's existing finalization guard.
- Accepted risk: a direct or malformed API request can persist and publish an inconsistent final state.

### 2026-12-02 — Strict required fields, tolerant additions

- Validate the schema version, server author, event/pool/match identity, persisted `match.updatedAt`, final state, mapped team seeds, and configured game scores.
- Reject malformed required fields and suspend on topology identity mismatch before writing.
- Ignore unknown additive fields for forward compatibility.
- Never use the publication envelope timestamp or descriptive labels for match ordering or routing.

### 2026-12-02 — Testing and pilot handled separately

- Supersedes the proposed synthetic-test release gate in this design.
- The maintainer owns deployment validation, pilot selection, and rollout procedure.
- Coding proceeds without further testing or pilot-design questions; local implementation checks remain required.

### Verified importer compatibility limitation

- Sixes cannot append a second tab under the same tournament ID; Replace would erase the first tab's Results.
- RevCo does not filter its roster by division tab and expects one fixed template/sheet per tournament import.
- Separate tournament IDs per pool are rejected because they change tournament identity and points behavior.
- Proposed resolution: connected trackers use one aggregate event-level standings import; legacy trackers may retain the existing single-tab flow.

### 2026-12-02 — Defer Regional Standings importer updates

- Accepted: continue generating multiple same-division tabs when no combined template fits cleanly.
- Deferred: Sixes Pool Tracker to Regional Standings aggregate import.
- Deferred: RevCo 4s Pool Tracker to Regional Standings aggregate import.
- Sequence: complete and validate Live Scoring to Pool Tracker synchronization first, then implement both importer updates.
- Known interim limitation: a generated multi-tab connected tracker must not be imported tab-by-tab under one tournament ID with the current importers.

## Follow-ups

- Retain Branch 1H as a required post-connection implementation phase.
- After each answer, record the decision, rationale, rejected alternatives, and new follow-up questions here.
