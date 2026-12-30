# REX-107 Core rehearsal

## Local reproduction

Use Node 22.11 or newer in the 22.x series, installed workspace dependencies, and the cached images `postgres:17-alpine` and `hasura/graphql-engine:v2.40.3.cli-migrations-v3`. From the Core root run:

```sh
node node_modules/typescript/bin/tsc -b 03_Modules/EVDriver 03_Modules/Transactions
bash 01_Data/test/migrations/run-partner-verification.sh
```

The runner creates its own database, random password, loopback ports, containers and network. It executes the REX-107 migrations against representative parent tables, reverses them and reapplies them. Hasura loads the REX-107 functions, new tables and changed relationships. The runner also injects REST starts and unlocks through the EVDriver APIs with the migrated database, simulated connection cache and queue sender. No charger or partner is contacted. Use `--postgres-only` when Hasura is unavailable. The synthetic EVSE row 36 and its public ID are fixture values. Use the production operator's reviewed map for any future cutover.

## Inventory and review (09)

In one read-only repeatable-read transaction against an authorized **rehearsal copy**, execute `schema-preflight.sql` and bind tenant ID and station ID to `station-snapshot.sql`. Save the single result object from the snapshot as JSON. Record any foreign key on Evses.evseTypeId, the referenced key and permitted values, paired uniqueness constraints and nullability. A station-scoped OCPP number must also satisfy that database's constraints. A missing tenant/location/station match returns no snapshot and puts the station on hold.

The snapshot needs the Core hold and discovery tables. A pending command, an unreviewed discovery or missing evidence for either puts the comparison on hold. A retired EVSE must remain available to historical reads. The snapshot enumerates every EVSE and outlet at the location, including unrelated stations, connector row and physical addresses, electrical specifications, tariff links and tenant partners. Review the tenant's receiver capability and assignment with OCPI's current visibility/exclusion evidence. Confirm charging mode with the operator. Database grouping alone cannot establish simultaneous hardware capability. Evaluate `history[].unknownOutlet` and `history[].unfinished` separately. Cross-check historical EVSE/connector tuples against prior reviewed mappings before classifying a mismatch as an exception.

For each connector in the proposed station, record `connectorRow,oldUid,oldPublicId,uid,publicId`; provide the original snapshot's `station` and either `SIMULTANEOUS` or `SINGLE_VEHICLE` in `mode`. Use this offline comparison after a dry run:

```sh
node Server/test/rex-107/review-map.cjs before.json proposed.json after.json
```

MATCH establishes the local mapping comparison. Keep separate receiver read-back evidence for the complete authorized location. Preserve before/after snapshots, reverse map, schema report, timestamp, exact request IDs and revisions with the rehearsal evidence.

## Rehearsal, pilot and expansion (10–12)

1. Gate the rehearsal on 02, 07, 08 and 09. Use a clean copy and simulated partners and charger. Exercise both station modes, status updates, commands with and without a connector, rejection of stale combinations, unplug/reconnect, billing and final CDR counts. Exercise a missed receiver read after acknowledged publish, independent retries, revocation and worker restart.
2. At the approved pilot window, enumerate partners again, re-read the snapshot, verify the station is idle including finalizing sessions, drain in-flight outbound commands and revalidate the revision and access. A changed roster, mapping, busy session, unresolved historical identity or unresolved schema discrepancy puts the pilot on hold.
3. Submit the exact reviewed assignment through Gateway's guarded commit. At location 16 require connector row 45 on 75250-001::35 and row 46 on the reviewed new UID, verify both physical numbers, every public EVSE ID and all unrelated outlets. Confirm session 1789 still uses the old UID and connector 46 and has no CDR. Confirm existing historical CDR reads from stored evidence.
4. Collect a fresh verified result for every eligible receiver and a current exclusion with reason for every other tenant partner. Verify restricted pull separately. A delivery acknowledgement or unavailable GET leaves evidence outstanding. Hold expansion and retry an isolated receiver without undoing the station.
5. For a routing/configuration defect, hold command dispatch, confirm idle, re-preview against the current snapshot and apply the saved reverse assignment through the same guarded commit. Preserve connector rows and retire the newly introduced EVSE. After a full split, where every connector received a new EVSE, the saved reverse assignment is refused because the first connector may not return to its retired EVSE. Regroup all connectors on the first connector's current EVSE instead. Repeat the map check, historical reads, commands and receiver verification for the restored revision. Release the hold after evidence review.
6. Require signed pilot evidence before the next batch. Re-inventory each station at its window, skip an already verified identical map, and record migrated, deferred and excluded stations with reasons. Stop on unresolved differences or routing/billing discrepancies. Staging and production execution require separate authorization.

For an unresolved outbound command, retain its station hold across worker restarts. Core releases an unlock on its charger response, a rejected start on its response, and an accepted start when it records a matching new transaction. The start may be up to one minute earlier than the hold, because the charger clock can run behind. One start releases every earlier attempt by the same driver on that connector. A hold older than 15 minutes stays in the table but no longer blocks a setup edit. An active or finalizing session still blocks it.

## Recovering an orphaned command hold

This is needed only when an edit cannot wait for the 15-minute limit.

Keep topology edits paused. With an authorized Sequelize connection, call
`require('./Server/test/rex-107/recover-command.cjs')(db, tenantId, stationId)`
for the pending commands. Save the command ID, exact returned timestamp and action.
Check the dispatch queue, charger response, transaction history and operator evidence
for a terminal outcome or confirmed cancellation. A timeout, clock skew or elapsed
time alone cannot establish that a late start is impossible. Leave uncertain holds in place.

Only after approval, pass a fourth argument `{ id, requestedAt, terminal: true }`
for one confirmed command. Record the evidence and returned ID in the incident log.
Recovery takes the station lock and refuses active or finalizing sessions and stale
selections. Repeat the inspection and obtain a fresh topology preview. Never clear
all holds for a station or infer an unplug time.
