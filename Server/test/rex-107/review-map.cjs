// SPDX-License-Identifier: Apache-2.0
// Offline review: node review-map.cjs before.json proposed.json after.json
const { readFileSync } = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

function reviewMap(before, plan, after) {
  const holds = new Set();
  const check = (valid, reason) => {
    if (!valid) holds.add(reason);
  };
  const station = before.station.id;
  check(isDeepStrictEqual(before.station, after.station), 'Station identity or location changed');
  check(isDeepStrictEqual(before.partners, after.partners), 'Partner inventory changed');
  check(isDeepStrictEqual(before.history, after.history), 'Historical references changed');
  check(
    !before.history.some((x) => x.unknownOutlet || x.unfinished),
    'Session identity or finalization needs review',
  );
  check(
    isDeepStrictEqual(plan.station, before.station),
    'Plan belongs to another station snapshot',
  );
  check(['SIMULTANEOUS', 'SINGLE_VEHICLE'].includes(plan.mode), 'Hardware mode needs review');
  const local = (snapshot) => snapshot.outlets.filter((o) => o.stationId === station);
  const unrelated = (snapshot) => snapshot.outlets.filter((o) => o.stationId !== station);
  check(isDeepStrictEqual(unrelated(before), unrelated(after)), 'Unrelated outlets changed');
  check(
    isDeepStrictEqual(
      before.evses.filter((e) => e.stationId !== station),
      after.evses.filter((e) => e.stationId !== station),
    ),
    'Unrelated EVSEs changed',
  );
  const prior = local(before),
    current = local(after);
  check(
    prior.length > 0 && current.length === prior.length && plan.outlets.length === prior.length,
    'Outlet inventory changed',
  );
  const ids = new Set(),
    physical = new Set(),
    groups = new Set();
  for (const outlet of prior) {
    const row = outlet.connectorRow;
    const planned = plan.outlets.filter((o) => o.connectorRow === row);
    const matches = current.filter((o) => o.connectorRow === row);
    check(
      outlet.uid &&
        !outlet.removed &&
        outlet.physicalNumber > 0 &&
        !physical.has(outlet.physicalNumber),
      'Invalid or ambiguous source assignment',
    );
    physical.add(outlet.physicalNumber);
    if (ids.has(row) || planned.length !== 1 || matches.length !== 1) {
      holds.add('Missing or duplicate connector row');
      continue;
    }
    ids.add(row);
    const [target] = planned,
      [result] = matches;
    check(
      target.oldUid === outlet.uid && target.oldPublicId === outlet.publicId,
      'Source mapping drifted',
    );
    check(
      target.uid === result.uid &&
        target.publicId === result.publicId &&
        !result.removed &&
        result.uid === station + '::' + result.evseRow &&
        result.evseRow > 0,
      'Result differs from reviewed assignment',
    );
    const preserved = ({
      uid,
      publicId,
      evseRow,
      evseTypeId,
      evseTypeConnectorId,
      removed,
      ...rest
    }) => rest;
    check(
      isDeepStrictEqual(preserved(outlet), preserved(result)),
      'Physical connector, specifications or tariffs changed',
    );
    if (before.station.protocol === 'ocpp2.0.1') {
      check(
        outlet.evseTypeId === result.evseTypeId &&
          outlet.evseTypeConnectorId === result.evseTypeConnectorId,
        'Native OCPP 2.0.1 physical address changed',
      );
    }
    groups.add(result.uid);
  }
  check(
    groups.size === (plan.mode === 'SIMULTANEOUS' ? prior.length : 1),
    'Grouping differs from hardware mode',
  );
  const first = [...prior].sort((a, b) => a.physicalNumber - b.physicalNumber)[0];
  if (first) {
    // Same exception as check_station_topology: a full split retires the shared EVSE.
    const fullSplit =
      plan.mode === 'SIMULTANEOUS' &&
      prior.filter((o) => o.uid === first.uid).length > 1 &&
      after.evses.some((e) => e.id === first.evseRow && e.stationId === station && e.removed);
    check(
      fullSplit ||
        plan.outlets.find((o) => o.connectorRow === first.connectorRow)?.uid === first.uid,
      'First outlet lost its existing UID',
    );
  }
  for (const snapshot of [before, after]) {
    check(snapshot.pendingCommand === false, 'Pending command or missing command evidence');
    check(
      snapshot.pendingDiscovery === false,
      'Unreviewed discovery or missing discovery evidence',
    );
    const equipment = snapshot.evses.filter((e) => e.stationId === station);
    for (const transaction of snapshot.history) {
      check(
        equipment.some((e) => e.id === transaction.evseId),
        'Historical EVSE reference missing',
      );
    }
    const addresses = new Set();
    const numbers = new Set();
    for (const e of equipment.filter((e) => !e.removed)) {
      check(
        Number.isInteger(e.evseTypeId) && e.evseTypeId > 0 && !numbers.has(e.evseTypeId),
        'Invalid or duplicate physical EVSE number',
      );
      numbers.add(e.evseTypeId);
    }
    for (const o of local(snapshot)) {
      const address = [o.evseRow, o.evseTypeConnectorId].join('/');
      check(
        Number.isInteger(o.evseTypeConnectorId) &&
          o.evseTypeConnectorId > 0 &&
          !addresses.has(address),
        'Invalid or duplicate EVSE-local connector number',
      );
      addresses.add(address);
      check(
        equipment.some(
          (e) =>
            e.id === o.evseRow &&
            !e.removed &&
            e.publicId === o.publicId &&
            e.evseTypeId === o.evseTypeId &&
            o.uid === station + '::' + e.id,
        ),
        'Outlet has no matching active EVSE',
      );
    }
  }
  for (const e of before.evses.filter((e) => e.stationId === station)) {
    check(
      after.evses.some(
        (saved) =>
          saved.id === e.id && saved.stationId === station && saved.publicId === e.publicId,
      ),
      'Existing EVSE deleted or public ID changed',
    );
  }
  for (const e of after.evses.filter((e) => e.stationId === station && !e.removed)) {
    if (!before.evses.some((old) => old.id === e.id && old.stationId === station)) {
      check(
        typeof e.publicId === 'string' && e.publicId.trim().length > 0,
        'New public EVSE ID missing',
      );
    }
  }
  const active = after.evses.filter((e) => !e.removed);
  const publicIds = active.filter((e) => e.publicId).map((e) => e.publicId.toUpperCase());
  check(new Set(publicIds).size === publicIds.length, 'Public EVSE ID collision');
  check(
    active
      .filter((e) => e.stationId === station)
      .every((e) => current.some((o) => o.evseRow === e.id)),
    'Unexpected active EVSE',
  );
  return { decision: holds.size ? 'HOLD' : 'MATCH', reasons: [...holds] };
}

module.exports = { reviewMap };
if (require.main === module) {
  const files = process.argv.slice(2);
  if (files.length !== 3) throw Error('Expected before.json proposed.json after.json');
  const result = reviewMap(...files.map((file) => JSON.parse(readFileSync(file, 'utf8'))));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.decision === 'MATCH' ? 0 : 1;
}
