// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { resolve } from 'node:path';

const { reviewMap } = require(resolve(__dirname, '../../../Server/test/rex-107/review-map.cjs'));

const lost = 'First outlet lost its existing UID';
const id = 'S';

type Evse = { row: number; removed?: boolean };

// `assignment` lists the EVSE row of connector 1, 2, ... in order.
const snapshot = (evses: Evse[], assignment: number[]) => ({
  station: { id, tenantId: 1, locationId: 16, protocol: 'ocpp1.6' },
  partners: [],
  history: [],
  pendingCommand: false,
  pendingDiscovery: false,
  evses: evses.map(({ row, removed = false }) => ({
    stationId: id,
    id: row,
    evseTypeId: row,
    publicId: `E${row}`,
    removed,
  })),
  outlets: assignment.map((row, i) => ({
    stationId: id,
    connectorRow: 45 + i,
    physicalNumber: i + 1,
    evseTypeConnectorId: assignment.slice(0, i).filter((other) => other === row).length + 1,
    evseRow: row,
    uid: `${id}::${row}`,
    publicId: `E${row}`,
    evseTypeId: row,
    removed: evses.find((e) => e.row === row)?.removed ?? false,
    tariffs: [],
  })),
});

type Snapshot = ReturnType<typeof snapshot>;

const review = (before: Snapshot, after: Snapshot, mode = 'SIMULTANEOUS') =>
  reviewMap(
    before,
    {
      station: before.station,
      mode,
      outlets: before.outlets.map((o, i) => ({
        connectorRow: o.connectorRow,
        oldUid: o.uid,
        oldPublicId: o.publicId,
        uid: after.outlets[i].uid,
        publicId: after.outlets[i].publicId,
      })),
    },
    after,
  );

describe('review-map first outlet identity', () => {
  const shared = snapshot([{ row: 1 }], [1, 1]);

  it('matches a split that gives every connector a new EVSE and retires the old one', () => {
    const after = snapshot([{ row: 1, removed: true }, { row: 2 }, { row: 3 }], [2, 3]);
    expect(review(shared, after)).toEqual({ decision: 'MATCH', reasons: [] });
  });

  it('matches a split where the first connector keeps its EVSE', () => {
    const after = snapshot([{ row: 1 }, { row: 2 }], [1, 2]);
    expect(review(shared, after)).toEqual({ decision: 'MATCH', reasons: [] });
  });

  it('holds when the old EVSE stays active', () => {
    const after = snapshot([{ row: 1 }, { row: 2 }, { row: 3 }], [2, 3]);
    expect(review(shared, after).reasons).toContain(lost);
  });

  it('holds when the old EVSE held one connector', () => {
    const after = snapshot([{ row: 1, removed: true }, { row: 2 }], [2]);
    expect(review(snapshot([{ row: 1 }], [1]), after).reasons).toEqual([lost]);
  });

  it('holds when connectors move together for one vehicle at a time', () => {
    const after = snapshot([{ row: 1, removed: true }, { row: 2 }], [2, 2]);
    expect(review(shared, after, 'SINGLE_VEHICLE').reasons).toEqual([lost]);
  });
});
