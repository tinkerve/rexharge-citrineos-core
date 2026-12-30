// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryTypes, Sequelize } from 'sequelize';
import { parse } from 'yaml';
import migration = require('../../../migrations/20261215000000-create-tenant-partner-location-verifications');

import work = require('../../../migrations/20261215000001-partner-verification-work');

import changes = require('../../../migrations/20261215000002-queue-partner-mapping-changes');
import connectorStatus = require('../../../migrations/20261216000000-add-unknown-connector-status');
import guards = require('../../../migrations/20261215000003-station-topology-guards');
import fullSplit = require('../../../migrations/20261228000000-station-topology-full-split');
import holdExpiry = require('../../../migrations/20261230000000-expire-station-command-holds');
import {
  consumeRemoteStart,
  lockStationTopology,
} from '../../src/layers/sequelize/repository/lockStationTopology';
import { SequelizeLocationRepository } from '../../src/layers/sequelize/repository/Location';
import { DataTypes, Transaction } from 'sequelize';
import { Sequelize as ModelSequelize } from 'sequelize-typescript';
import { BootstrapConfig } from '@citrineos/base';
import { Connector } from '../../src/layers/sequelize/model/Location/Connector';
const name = 'TenantPartnerLocationVerifications';
const table = `"${name}"`;
const expected = { locationId: '16', evses: [{ uid: 'A', evse_id: null, connectorIds: ['45'] }] };
const observed = { locationId: '16', evses: [] };
const delta = [{ path: '/evses/A', expected: expected.evses[0], observed: null }];
const revision = createHash('sha256').update(JSON.stringify(expected)).digest('hex');

const database = process.env.REX107_TEST_DB;
// Only the disposable runner supplies the generated credentials and loopback ports.
(database ? describe : describe.skip)('partner verification on PostgreSQL', () => {
  let db: Sequelize;
  let previousDefinition: string;
  beforeAll(async () => {
    if (!database || !/^verification_[a-f0-9]{32}$/.test(database))
      throw Error('Expected disposable database');
    db = new Sequelize(database, 'postgres', process.env.REX107_TEST_PASSWORD, {
      dialect: 'postgres',
      host: '127.0.0.1',
      port: Number(process.env.REX107_TEST_PG_PORT),
      logging: false,
    });
    db.define(
      Connector.MODEL_NAME,
      {
        id: { type: DataTypes.INTEGER, primaryKey: true },
        tenantId: DataTypes.INTEGER,
        stationId: DataTypes.STRING,
        connectorId: DataTypes.INTEGER,
        status: DataTypes.STRING,
        evseId: DataTypes.INTEGER,
        evseTypeConnectorId: DataTypes.INTEGER,
        timestamp: DataTypes.DATE,
      },
      { timestamps: false, tableName: 'Connectors' },
    );
    await db.query(readFileSync(resolve(__dirname, 'partner-verification-fixture.sql'), 'utf8'));
    // Match the original Core schema. The shared fixture uses text for status.
    await db.query(`
      CREATE TYPE "enum_Connectors_status" AS ENUM (
        'Available', 'Preparing', 'Charging', 'SuspendedEVSE', 'SuspendedEV',
        'Finishing', 'Reserved', 'Unavailable', 'Faulted'
      );
      ALTER TABLE "Connectors" ALTER COLUMN status DROP DEFAULT;
      ALTER TABLE "Connectors" ALTER COLUMN status TYPE "enum_Connectors_status"
        USING status::"enum_Connectors_status";
    `);
    await migration.up(db.getQueryInterface());
    await work.up(db.getQueryInterface());
    await changes.up(db.getQueryInterface());
    await guards.up(db.getQueryInterface());
    await connectorStatus.up(db.getQueryInterface());
    previousDefinition = (await topologyCheck()).definition;
    await fullSplit.up(db.getQueryInterface());
    await holdExpiry.up(db.getQueryInterface());
  });
  const topologyCheck = async () =>
    (
      await db.query<{ oid: number; definition: string }>(
        `SELECT oid, pg_get_functiondef(oid) AS definition FROM pg_proc
         WHERE proname='check_station_topology'`,
        { type: QueryTypes.SELECT },
      )
    )[0];
  const preview = async (station: string) => {
    const [row] = await db.query<{ snapshot: object }>(
      'SELECT snapshot FROM "StationTopologySnapshots" WHERE "tenantId"=1 AND "stationId"=$1',
      { bind: [station], type: QueryTypes.SELECT },
    );
    return row?.snapshot ?? null;
  };
  const blockers = async () =>
    (
      await db.query(
        `SELECT "pendingCommand","activeSession","finalizingSession" FROM "StationTopologySnapshots" WHERE "tenantId"=1 AND "stationId"='75250-001'`,
        { type: QueryTypes.SELECT },
      )
    )[0];
  const guard = (station: string, snapshot: object | null, transaction: Transaction) =>
    db.query('SELECT * FROM lock_station_topology(1,$1,$2)', {
      bind: [station, snapshot && JSON.stringify(snapshot)],
      transaction,
    });
  const finish = (station: string, mode: string, transaction: Transaction) =>
    db.query('SELECT * FROM check_station_topology(1,$1,$2)', {
      bind: [station, mode],
      transaction,
    });

  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.query(`DELETE FROM ${table}`);
  });

  const enqueue = (id = randomUUID(), partner = 1, location = 16) =>
    db.query(
      `INSERT INTO ${table} ("tenantPartnerId","locationId","requestId","expectedMapping","expectedRevision")
              VALUES ($1,$2,$3,$4,$5) RETURNING "requestId"`,
      {
        bind: [partner, location, id, JSON.stringify(expected), revision],
        type: QueryTypes.SELECT,
      },
    );

  const complete = (id: string, rev = revision) =>
    db.query(
      `UPDATE ${table} SET status='VERIFIED', "checkedAt"=now(),
              "observedMapping"="expectedMapping", differences='[]', "httpStatus"=200, "ocpiStatusCode"=1000
              WHERE "tenantPartnerId"=1 AND "locationId"=16 AND "requestId"=$1
                AND "expectedRevision"=$2 AND status='PENDING' RETURNING status`,
      { bind: [id, rev], type: QueryTypes.SELECT },
    );

  it('accepts Unknown for new outlets without changing existing connector statuses', async () => {
    const transaction = await db.transaction();
    try {
      const rows = await db.query(
        `INSERT INTO "Connectors" ("tenantId","stationId","evseId","connectorId","evseTypeConnectorId",status)
         VALUES (1,'adjacent',38,7,7,'Unknown') RETURNING status`,
        { type: QueryTypes.SELECT, transaction },
      );
      expect(rows).toEqual([{ status: 'Unknown' }]);
      expect(
        await db.query('SELECT status FROM "Connectors" WHERE id=48', {
          type: QueryTypes.SELECT,
          transaction,
        }),
      ).toEqual([{ status: 'Available' }]);
    } finally {
      await transaction.rollback();
    }
  });

  it('rolls down and back up with parent data intact and accepts a fresh request', async () => {
    await enqueue();
    await holdExpiry.down(db.getQueryInterface());
    await fullSplit.down(db.getQueryInterface());
    await connectorStatus.down();
    await guards.down(db.getQueryInterface());
    await changes.down(db.getQueryInterface());
    await work.down(db.getQueryInterface());
    await migration.down(db.getQueryInterface());
    expect(
      await db.query(`SELECT to_regclass('"${name}"') AS relation`, { type: QueryTypes.SELECT }),
    ).toEqual([{ relation: null }]);
    await migration.up(db.getQueryInterface());
    await work.up(db.getQueryInterface());
    await changes.up(db.getQueryInterface());
    await guards.up(db.getQueryInterface());
    await connectorStatus.up(db.getQueryInterface());
    await fullSplit.up(db.getQueryInterface());
    await holdExpiry.up(db.getQueryInterface());
    expect(await db.query(`SELECT * FROM ${table}`, { type: QueryTypes.SELECT })).toEqual([]);
    expect(await enqueue()).toHaveLength(1);
  });

  it('enforces both foreign keys and cascades deletion only for the affected pairs', async () => {
    for (const [p, l] of [
      [3, 16],
      [1, 18],
    ]) {
      await expect(enqueue(randomUUID(), p, l)).rejects.toMatchObject({
        original: { code: '23503' },
      });
    }
    await db.transaction(async (transaction) => {
      await db.query(
        'INSERT INTO "TenantPartners"(id) VALUES (3); INSERT INTO "Locations" VALUES (18)',
        { transaction },
      );
      await db.query(
        `INSERT INTO ${table} ("tenantPartnerId","locationId","requestId","expectedMapping","expectedRevision")
        SELECT p.id,l.id,gen_random_uuid(),$1,$2 FROM "TenantPartners" p CROSS JOIN "Locations" l WHERE p.id IN (1,2,3)`,
        { bind: [JSON.stringify(expected), revision], transaction },
      );
      await db.query(
        'DELETE FROM "TenantPartners" WHERE id=3; DELETE FROM "Locations" WHERE id=18',
        { transaction },
      );
      expect(
        await db.query(`SELECT "tenantPartnerId", "locationId" FROM ${table} ORDER BY 1,2`, {
          transaction,
          type: QueryTypes.SELECT,
        }),
      ).toEqual(
        [1, 2].flatMap((tenantPartnerId) =>
          [16, 17].map((locationId) => ({ tenantPartnerId, locationId })),
        ),
      );
    });
  });

  it.each([
    ['VERIFIED', expected, []],
    ['MISMATCHED', observed, delta],
    ['FAILED', null, null],
    ['AWAITING_PARTNER_EVIDENCE', null, null],
  ] as const)('records a valid %s check', async (status, mapping, diffs) => {
    await enqueue();
    const rows = await db.query(
      `UPDATE ${table} SET status=$1, "checkedAt"=now(), "observedMapping"=$2, differences=$3 RETURNING status, "observedMapping", differences`,
      {
        bind: [status, mapping && JSON.stringify(mapping), diffs && JSON.stringify(diffs)],
        type: QueryTypes.SELECT,
      },
    );
    expect(rows).toEqual([{ status, observedMapping: mapping, differences: diffs }]);
  });

  const verified = {
    status: 'VERIFIED',
    checkedAt: new Date(),
    observedMapping: expected,
    differences: [],
  };
  const mismatch = {
    ...verified,
    status: 'MISMATCHED',
    observedMapping: observed,
    differences: delta,
  };
  it.each<[string, Record<string, unknown>]>([
    ['unknown status', { status: 'SHOWN' }],
    ['checked pending request', { checkedAt: new Date() }],
    ['pending with old evidence', { observedMapping: expected }],
    ['invalid revision', { expectedRevision: 'wrong' }],
    ['missing location', { expectedMapping: { evses: [] } }],
    [
      'missing EVSE UID',
      { expectedMapping: { ...expected, evses: [{ evse_id: null, connectorIds: [] }] } },
    ],
    [
      'missing public ID field',
      { expectedMapping: { ...expected, evses: [{ uid: 'A', connectorIds: [] }] } },
    ],
    [
      'numeric connector ID',
      { expectedMapping: { ...expected, evses: [{ ...expected.evses[0], connectorIds: [45] }] } },
    ],
    ['verified without timestamp', { ...verified, checkedAt: null }],
    ['verified without observation', { ...verified, observedMapping: null }],
    ['verified with different observation', { ...verified, observedMapping: observed }],
    ['verified with differences', { ...verified, differences: delta }],
    ['mismatch with matching evidence', { ...mismatch, observedMapping: expected }],
    ['mismatch without differences', { ...mismatch, differences: [] }],
    ['mismatch with malformed observed mapping', { ...mismatch, observedMapping: {} }],
    ['malformed differences', { ...mismatch, differences: [123] }],
    ['incomplete difference', { ...mismatch, differences: [{ path: '/evses', expected: [] }] }],
  ])('rejects %s', async (_case, fields) => {
    await enqueue();
    const set = Object.keys(fields)
      .map((column, index) => `"${column}"=$${index + 1}`)
      .join(', ');
    const bind = Object.entries(fields).map(([column, value]) =>
      ['observedMapping', 'expectedMapping', 'differences'].includes(column) && value !== null
        ? JSON.stringify(value)
        : value,
    );
    await expect(db.query(`UPDATE ${table} SET ${set}`, { bind })).rejects.toMatchObject({
      original: { code: '23514' },
    });
  });

  it('arbitrates competing inserts and replacements and discards stale or duplicate completion', async () => {
    const attempts = [randomUUID(), randomUUID()];
    const inserts = await Promise.allSettled(attempts.map((id) => enqueue(id)));
    expect(inserts.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { original: { code: '23505' } } },
    ]);
    const first = attempts[inserts.findIndex((r) => r.status === 'fulfilled')];
    const replacements = [randomUUID(), randomUUID()];
    const writes = await Promise.all(
      replacements.map((id) =>
        db.query<{ requestId: string }>(
          `UPDATE ${table} SET "requestId"=$1, "requestedAt"=now() WHERE "tenantPartnerId"=1 AND "locationId"=16 AND "requestId"=$2 RETURNING "requestId"`,
          { bind: [id, first], type: QueryTypes.SELECT },
        ),
      ),
    );
    const winners = writes.flat();
    expect(winners).toHaveLength(1);
    const current = winners[0].requestId;
    expect(await complete(first)).toHaveLength(0);
    expect(await complete(current, '0'.repeat(64))).toHaveLength(0);
    expect(await complete(current)).toEqual([{ status: 'VERIFIED' }]);
    expect(await complete(current)).toHaveLength(0);
  });

  it('recovers an acknowledged publish at READ after worker loss, isolated from another partner', async () => {
    const id = randomUUID();
    await enqueue(id);
    await enqueue(randomUUID(), 2);
    await expect(db.query(`UPDATE ${table} SET phase='PUBLISH'`)).rejects.toMatchObject({
      original: { code: '23514' },
    });
    await db.query(`UPDATE ${table} SET operation='RESYNC', phase='PUBLISH' WHERE "requestId"=$1`, {
      bind: [id],
    });
    const claim = (owner: string, phase: string) =>
      db.query(
        `UPDATE ${table}
      SET "lockedBy"=$1, "lockedUntil"=now()+interval '1 minute', "attemptCount"="attemptCount"+1, "lastAttemptAt"=now()
      WHERE "tenantPartnerId"=1 AND "locationId"=16 AND "requestId"=$2 AND "expectedRevision"=$3
      AND phase=$4 AND status='PENDING' AND ("nextAttemptAt" IS NULL OR "nextAttemptAt"<=now())
      AND ("lockedUntil" IS NULL OR "lockedUntil"<=now()) RETURNING phase`,
        { bind: [owner, id, revision, phase], type: QueryTypes.SELECT },
      );
    const acknowledge = (owner: string) =>
      db.query(
        `UPDATE ${table} SET phase='READ', "attemptCount"=0,
      "lockedBy"=NULL,"lockedUntil"=NULL WHERE "tenantPartnerId"=1 AND "locationId"=16 AND "requestId"=$1
      AND "expectedRevision"=$2 AND phase='PUBLISH' AND status='PENDING' AND "lockedBy"=$3 RETURNING phase`,
        { bind: [id, revision, owner], type: QueryTypes.SELECT },
      );
    const old = randomUUID(),
      current = randomUUID();
    expect(await claim(old, 'PUBLISH')).toHaveLength(1);
    expect(await claim(current, 'PUBLISH')).toHaveLength(0);
    // Simulate expiry without sleeping, then a different worker process claims the row.
    await db.query(
      `UPDATE ${table} SET "lockedUntil"=now()-interval '1 second' WHERE "requestId"=$1`,
      { bind: [id] },
    );
    expect(await claim(current, 'PUBLISH')).toHaveLength(1);
    expect(await acknowledge(old)).toHaveLength(0);
    expect(await acknowledge(current)).toEqual([{ phase: 'READ' }]);
    expect(await claim(old, 'PUBLISH')).toHaveLength(0);
    expect(await claim(old, 'READ')).toHaveLength(1);
    await db.query(
      `UPDATE ${table} SET "lockedUntil"=NULL,"lockedBy"=NULL,"lastAttemptCode"='TIMEOUT',
      "nextAttemptAt"=now()+interval '1 minute' WHERE "requestId"=$1 AND "lockedBy"=$2`,
      { bind: [id, old] },
    );
    expect(await claim(current, 'READ')).toHaveLength(0);
    expect(
      await db.query(
        `SELECT phase,status,"attemptCount" FROM ${table} ORDER BY "tenantPartnerId"`,
        { type: QueryTypes.SELECT },
      ),
    ).toEqual([
      { phase: 'READ', status: 'PENDING', attemptCount: 1 },
      { phase: 'READ', status: 'PENDING', attemptCount: 0 },
    ]);
  });

  it('queues only committed changes and atomically promotes the latest authorized pair', async () => {
    const outbox = '"TenantPartnerLocationMappingChanges"';
    const edit = 'UPDATE "Evses" SET "evseId"=$1 WHERE id=35';
    const pending = () =>
      db.query<{ changeId: string; tenantPartnerId: number }>(
        `SELECT "changeId","tenantPartnerId" FROM ${outbox} ORDER BY "tenantPartnerId"`,
        { type: QueryTypes.SELECT },
      );
    await expect(
      db.transaction(async (transaction) => {
        await db.query(edit, { bind: ['rollback'], transaction });
        throw Error('simulate rollback');
      }),
    ).rejects.toThrow('simulate rollback');
    expect(await pending()).toEqual([]);
    await db.query(edit, { bind: ['revision1'] });
    const first = await pending();
    expect(first.map((row) => row.tenantPartnerId)).toEqual([1, 2]);
    await db.query(edit, { bind: ['MY*REX*E1'] });
    const latest = await pending();
    const promote = (token: string) =>
      db.query(`SELECT status,phase FROM queue_changed_partner_location(1,16,$1,$2,$3,$4)`, {
        bind: [token, randomUUID(), revision, JSON.stringify(expected)],
        type: QueryTypes.SELECT,
      });
    expect(await promote(first[0].changeId)).toEqual([]);
    expect(await promote(latest[0].changeId)).toEqual([{ status: 'PENDING', phase: 'PUBLISH' }]);
    expect(await promote(latest[0].changeId)).toEqual([]);
    expect(await pending()).toEqual([latest[1]]);
    await db.query('DELETE FROM "TenantPartnerLocations" WHERE "tenantPartnerId"=2');
    expect(await pending()).toEqual([]);
    await db.query('INSERT INTO "TenantPartnerLocations" VALUES (2,16)');
  });

  it.each(['SIMULTANEOUS', 'SINGLE_VEHICLE'])('guards atomic creation in %s mode', async (mode) => {
    const station = mode.toLowerCase();
    await db.transaction(async (transaction) => {
      await guard(station, null, transaction);
      await db.query(`INSERT INTO "ChargingStations" VALUES ($1,1,17,'ocpp1.6')`, {
        bind: [station],
        transaction,
      });
      const groups = mode === 'SIMULTANEOUS' ? 2 : 1;
      await db.query(
        `INSERT INTO "Evses" ("tenantId","stationId","evseTypeId","evseId")
        SELECT 1,$1,n,$1||'-'||n FROM generate_series(1,$2) n`,
        { bind: [station, groups], transaction },
      );
      await db.query(
        `INSERT INTO "Connectors" ("tenantId","stationId","evseId","connectorId","evseTypeConnectorId")
        SELECT 1,$1,e.id,n,CASE WHEN $2=1 THEN n ELSE 1 END FROM generate_series(1,2) n
        JOIN "Evses" e ON e."stationId"=$1 AND e."evseTypeId"=least(n,$2)`,
        { bind: [station, groups], transaction },
      );
      await finish(station, mode, transaction);
    });
    await expect(db.transaction((t) => guard(station, null, t))).rejects.toThrow(/refresh preview/);
  });

  it.each([
    `UPDATE "ChargingStations" SET "chargePointVendor"='new' WHERE id='75250-001'`,
    `UPDATE "ChargingStations" SET "chargePointModel"='new' WHERE id='75250-001'`,
    `UPDATE "Evses" SET "physicalReference"='new' WHERE id=35`,
  ])('rejects stale equipment details after %s', async (sql) => {
    const token = await preview('75250-001');
    await expect(
      db.transaction(async (transaction) => {
        await db.query(sql, { transaction });
        await guard('75250-001', token, transaction);
      }),
    ).rejects.toThrow(/refresh preview/);
  });

  it('rolls back an edit linking a station to a different tenant location', async () => {
    const token = await preview('75250-001');
    await expect(
      db.transaction(async (transaction) => {
        await guard('75250-001', token, transaction);
        await db.query(
          `INSERT INTO "Locations" VALUES (119,2);
        UPDATE "ChargingStations" SET "locationId"=119 WHERE id='75250-001'`,
          { transaction },
        );
        await finish('75250-001', 'SINGLE_VEHICLE', transaction);
      }),
    ).rejects.toThrow(/tenant scope/);
    expect(await preview('75250-001')).toEqual(token);
  });

  it('serializes an onboarding retry and first sighting with an admin creation', async () => {
    const stationId = 'onboarding-race';
    const repo = new SequelizeLocationRepository(
      {} as BootstrapConfig,
      undefined,
      db as ModelSequelize,
    );
    const save = await db.transaction();
    try {
      await guard(stationId, null, save);
      await db.query(
        `INSERT INTO "ChargingStations" VALUES ('onboarding-race',1,17,'ocpp1.6');
        INSERT INTO "Evses" VALUES (650,1,'onboarding-race',1,'MY*REX*RACE',false);
        INSERT INTO "Connectors"(id,"tenantId","stationId","evseId","connectorId","evseTypeConnectorId",status)
          VALUES(651,1,'onboarding-race',650,1,1,'Unknown')`,
        { transaction: save },
      );
      const retry = expect(db.transaction((t) => guard(stationId, null, t))).rejects.toThrow(
        /refresh preview/,
      );
      const sighting = repo.recordOcpp16ConnectorStatus(
        1,
        { tenantId: 1, stationId, connectorId: 1, status: 'Available' } as Connector,
        true,
      );
      await finish(stationId, 'SIMULTANEOUS', save);
      await save.commit();
      await Promise.all([retry, sighting]);
    } finally {
      if (!(save as Transaction & { finished?: string }).finished) await save.rollback();
    }
    expect(
      await db.query(`SELECT id,status FROM "Connectors" WHERE "stationId"=$1`, {
        bind: [stationId],
        type: QueryTypes.SELECT,
      }),
    ).toEqual([{ id: 651, status: 'Available' }]);
    expect(await preview(stationId)).toMatchObject({ discoveries: null });
  });

  it('holds unapproved discoveries, ignores connector zero, and reuses a commissioned row', async () => {
    const repo = new SequelizeLocationRepository(
      {} as BootstrapConfig,
      undefined,
      db as ModelSequelize,
    );
    const station = 'adjacent';
    const report = (number: number, allowed: boolean) =>
      repo.recordOcpp16ConnectorStatus(
        1,
        { stationId: station, tenantId: 1, connectorId: number, status: 'Available' } as Connector,
        allowed,
      );
    const list = () =>
      db.query('SELECT id,"connectorId" FROM "StationConnectorDiscoveries"', {
        type: QueryTypes.SELECT,
      });
    await report(0, true);
    await report(9, false);
    await report(1, true);
    expect(await list()).toEqual([]);
    await Promise.all([report(9, true), report(9, true)]);
    const pending = await list();
    expect(pending).toEqual([{ id: expect.any(String), connectorId: 9 }]);
    const insert = `INSERT INTO "Connectors" ("tenantId","stationId","evseId","connectorId","evseTypeConnectorId") VALUES (1,'adjacent',38,9,9)`;
    await expect(db.query(insert)).rejects.toThrow(/review/);
    await expect(db.query('UPDATE "Connectors" SET "connectorId"=9 WHERE id=48')).rejects.toThrow(
      /review/,
    );
    const token = await preview(station);
    const approve = (withSpecs: boolean) =>
      db.transaction(async (transaction) => {
        await guard(station, token, transaction);
        await db.query('DELETE FROM "StationConnectorDiscoveries" WHERE id=$1', {
          bind: [(pending[0] as { id: string }).id],
          transaction,
        });
        await db.query(insert, { transaction });
        if (withSpecs) {
          await db.query(
            `UPDATE "Connectors" SET type='IEC_62196_T2',format='SOCKET',"powerType"='AC_3_PHASE',
          "maximumVoltage"=400,"maximumAmperage"=32 WHERE "stationId"='adjacent' AND "connectorId"=9;
          INSERT INTO "Tariffs" SELECT 2,1,id FROM "Connectors" WHERE "stationId"='adjacent' AND "connectorId"=9`,
            { transaction },
          );
        }
        await finish(station, 'SINGLE_VEHICLE', transaction);
      });
    await expect(approve(false)).rejects.toThrow(/socket, power and tariff/);
    expect(await list()).toEqual(pending);
    await approve(true);
    await report(9, true);
    expect(await list()).toEqual([]);
    expect(
      await db.query(
        'SELECT id,status FROM "Connectors" WHERE "stationId"=$1 AND "connectorId"=9',
        { bind: [station], type: QueryTypes.SELECT },
      ),
    ).toEqual([{ id: expect.any(Number), status: 'Available' }]);
    await expect(db.transaction((t) => guard(station, token, t))).rejects.toThrow(
      /refresh preview/,
    );
  });

  it('updates OCPP 2.0.1 status by physical EVSE and its local connector number', async () => {
    const repo = new SequelizeLocationRepository(
      {} as BootstrapConfig,
      undefined,
      db as ModelSequelize,
    );
    await db.query(`INSERT INTO "ChargingStations" VALUES ('iso201',1,17,'ocpp2.0.1');
      INSERT INTO "Evses" VALUES (60,1,'iso201',10,'MY*REX*IA',false),(61,1,'iso201',20,'MY*REX*IB',false);
      INSERT INTO "Connectors"(id,"tenantId","stationId","evseId","connectorId","evseTypeConnectorId",status)
        VALUES (80,1,'iso201',60,1,1,'Available'),(81,1,'iso201',61,2,1,'Available')`);
    const event = {
      tenantId: 1,
      stationId: 'iso201',
      connectorId: 1,
      status: 'Charging',
      timestamp: new Date().toISOString(),
    } as Connector;
    expect((await repo.createOrUpdateConnector(1, event, 20))?.id).toBe(81);
    expect(await repo.createOrUpdateConnector(1, event, 999)).toBeUndefined();
    expect(
      await db.query(
        'SELECT "connectorId",status FROM "Connectors" WHERE "stationId"=$1 ORDER BY id',
        { bind: ['iso201'], type: QueryTypes.SELECT },
      ),
    ).toEqual([
      { connectorId: 1, status: 'Available' },
      { connectorId: 2, status: 'Charging' },
    ]);
    const previous = await preview('iso201');
    await expect(
      db.transaction(async (transaction) => {
        await guard('iso201', previous, transaction);
        await db.query('UPDATE "Connectors" SET "evseTypeConnectorId"=2 WHERE id=81', {
          transaction,
        });
        await finish('iso201', 'SIMULTANEOUS', transaction);
      }),
    ).rejects.toThrow(/physical address changed/);
  });

  it('holds an outbound start through the dispatch gap and rejects stale or unauthorized tuples', async () => {
    const repo = new SequelizeLocationRepository(
      {} as BootstrapConfig,
      undefined,
      db as ModelSequelize,
    );
    const stationId = '75250-001',
      token = await preview(stationId);
    const expected = {
      expectedLocationId: 16,
      expectedEvseUid: '75250-001::35',
      expectedConnectorRowId: 46,
      expectedTenantPartnerId: 1,
    };
    const command = {
      id: randomUUID(),
      tenantId: 1,
      stationId,
      protocol: 'ocpp1.6',
      action: 'RemoteStartTransaction',
      physicalConnectorId: 2,
      idTag: 'SYNTHETIC',
      expected,
    };
    await expect(
      repo.holdStationCommand({
        ...command,
        expected: { ...expected, expectedEvseUid: '75250-001::99' },
      }),
    ).rejects.toThrow(/assignment/);
    await expect(
      repo.holdStationCommand({
        ...command,
        expected: { ...expected, expectedTenantPartnerId: 4 },
      }),
    ).rejects.toThrow(/assignment/);
    await expect(repo.holdStationCommand({ ...command, physicalConnectorId: 1 })).rejects.toThrow(
      /assignment/,
    );
    await db.query('UPDATE "Connectors" SET status=$1 WHERE id=46', { bind: ['Faulted'] });
    await expect(repo.holdStationCommand(command)).rejects.toThrow(/assignment/);
    await db.query('UPDATE "Connectors" SET status=$1 WHERE id=46', { bind: ['Available'] });
    await repo.holdStationCommand(command);
    expect(await blockers()).toEqual({
      pendingCommand: true,
      activeSession: false,
      finalizingSession: false,
    });
    const later = new Date(Date.now() + 60000).toISOString();
    await db.transaction((t) =>
      consumeRemoteStart(db, t, 1, stationId, later, { connectorId: 1, idTag: 'SYNTHETIC' }),
    );
    await expect(db.transaction((t) => guard(stationId, token, t))).rejects.toThrow(
      /pending start/,
    );
    await db.transaction((t) =>
      consumeRemoteStart(db, t, 1, stationId, later, { connectorId: 2, idTag: 'SYNTHETIC' }),
    );
    await db.transaction((t) => guard(stationId, token, t));
    const unlock = { ...command, action: 'UnlockConnector', id: randomUUID() };
    await repo.holdStationCommand(unlock);
    await repo.releaseStationCommand(2, stationId, unlock.id);
    await expect(db.transaction((t) => guard(stationId, token, t))).rejects.toThrow(
      /pending start/,
    );
    await repo.releaseStationCommand(1, stationId, unlock.id);
    await db.transaction((t) => guard(stationId, token, t));
  });

  describe('stale command holds', () => {
    const stationId = '75250-001';
    const requested = Date.parse('2026-12-26T01:19:12.197Z');
    const hold = (over: { idTag?: string; connector?: number | null; at?: number } = {}) =>
      db.query(
        `INSERT INTO "StationCommandHolds"(id,"tenantId","stationId",protocol,action,"physicalConnectorId","tokenFingerprint","requestedAt")
         VALUES ($1,1,$2,'ocpp1.6','RemoteStartTransaction',$3,encode(sha256(convert_to($1::text || $4::text,'UTF8')),'hex'),$5)`,
        {
          bind: [
            randomUUID(),
            stationId,
            over.connector === undefined ? 1 : over.connector,
            over.idTag ?? 'DRIVER',
            new Date(over.at ?? requested).toISOString(),
          ],
        },
      );
    const started = (offset: number) =>
      db.transaction((t) =>
        consumeRemoteStart(db, t, 1, stationId, new Date(requested + offset).toISOString(), {
          connectorId: 1,
          idTag: 'DRIVER',
        }),
      );
    const count = async () =>
      (
        await db.query('SELECT id FROM "StationCommandHolds" WHERE "stationId"=$1', {
          bind: [stationId],
          type: QueryTypes.SELECT,
        })
      ).length;
    const clear = () => db.query('DELETE FROM "StationCommandHolds"');
    beforeEach(clear);
    afterEach(clear);

    it('releases a start whose charger clock runs behind the server', async () => {
      await hold();
      await started(-1720);
      expect(await count()).toBe(0);
    });
    it('keeps the hold when a much older offline start is replayed', async () => {
      await hold();
      await started(-61000);
      expect(await count()).toBe(1);
    });
    it('releases every earlier attempt by the same driver on that connector', async () => {
      await hold({ at: requested - 327000 });
      await hold({ connector: null });
      await hold();
      await started(500);
      expect(await count()).toBe(0);
    });
    it('keeps holds of other drivers and other connectors', async () => {
      await hold({ idTag: 'OTHER' });
      await hold({ connector: 2 });
      await started(500);
      expect(await count()).toBe(2);
    });
    it('stops blocking an edit 15 minutes after an unanswered command', async () => {
      const token = await preview(stationId);
      await hold({ at: Date.now() - 14 * 60000 });
      expect(await blockers()).toMatchObject({ pendingCommand: true });
      await expect(db.transaction((t) => guard(stationId, token, t))).rejects.toThrow(
        /pending start/,
      );
      await clear();
      await hold({ at: Date.now() - 16 * 60000 });
      expect(await blockers()).toMatchObject({ pendingCommand: false });
      await db.transaction((t) => guard(stationId, token, t));
    });
    it('restores the previous rule when the migration is reverted', async () => {
      await hold({ at: Date.now() - 16 * 60000 });
      await holdExpiry.down(db.getQueryInterface());
      expect(await blockers()).toMatchObject({ pendingCommand: true });
      await holdExpiry.up(db.getQueryInterface());
      expect(await blockers()).toMatchObject({ pendingCommand: false });
    });
  });

  it('serializes an incoming start with edit and holds the station until finalization', async () => {
    const station = '75250-001',
      token = await preview(station);
    const start = await db.transaction();
    let edit: Promise<unknown>;
    try {
      await lockStationTopology(db, start, 1, station);
      await db.query(
        `INSERT INTO "Transactions"(id,"tenantId","stationId","isActive") VALUES (2000,1,$1,true)`,
        { bind: [station], transaction: start },
      );
      edit = db.transaction((t) => guard(station, token, t));
      // Attach the rejection handler before releasing the competing transaction.
      const rejected = expect(edit).rejects.toThrow(/unfinished session/);
      await start.commit();
      await rejected;
      expect(await blockers()).toEqual({
        pendingCommand: false,
        activeSession: true,
        finalizingSession: false,
      });
    } finally {
      if (!(start as Transaction & { finished?: string }).finished) await start.rollback();
    }
    await db.query(
      `UPDATE "Transactions" SET "isActive"=false,"endTime"=now(),"stoppedReason"='Remote' WHERE id=2000`,
    );
    await expect(db.transaction((t) => guard(station, token, t))).rejects.toThrow(
      /unfinished session/,
    );
    expect(await blockers()).toEqual({
      pendingCommand: false,
      activeSession: false,
      finalizingSession: true,
    });
    await db.query('DELETE FROM "Transactions" WHERE id=2000');
  });

  it('rehearses the pilot split and rollback against read-only inventory and historical IDs', async () => {
    const dir = resolve(__dirname, '../../../Server/test/rex-107');
    const sql = readFileSync(resolve(dir, 'station-snapshot.sql'), 'utf8');
    const snapshot = () =>
      db.transaction(async (transaction) => {
        await db.query('SET TRANSACTION READ ONLY', { transaction });
        const [row] = await db.query<any>(sql, {
          bind: [1, '75250-001'],
          type: QueryTypes.SELECT,
          transaction,
        });
        return row;
      });
    const { reviewMap } = require(resolve(dir, 'review-map.cjs'));
    const physicalColumns = await db.query<{ relation: string; column_name: string }>(
      readFileSync(resolve(dir, 'schema-preflight.sql'), 'utf8'),
      { type: QueryTypes.SELECT },
    );
    expect(physicalColumns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ relation: '"Evses"', column_name: 'evseTypeId' }),
        expect.objectContaining({ relation: '"Connectors"', column_name: 'evseTypeConnectorId' }),
      ]),
    );
    const before = await snapshot();
    expect(await snapshot()).toEqual(before);
    expect(before.partners.map((p: { id: number }) => p.id)).toEqual([1, 2, 4]);
    expect(before.partners[0].hasReceiver).toBe(true);
    expect(before.history[0]).toMatchObject({
      id: 1789,
      connectorId: 46,
      evseId: 35,
      unknownOutlet: false,
      unfinished: false,
      cdrs: null,
    });
    const plan = {
      station: before.station,
      mode: 'SIMULTANEOUS',
      outlets: [
        {
          connectorRow: 45,
          oldUid: '75250-001::35',
          oldPublicId: 'MY*REX*E1',
          uid: '75250-001::35',
          publicId: 'MY*REX*E1',
        },
        {
          connectorRow: 46,
          oldUid: '75250-001::35',
          oldPublicId: 'MY*REX*E1',
          uid: '75250-001::36',
          publicId: 'MY*REX*E2',
        },
      ],
    };
    expect(reviewMap(before, plan, before).decision).toBe('HOLD');
    const beforeToken = await preview(before.station.id);
    await db.transaction(async (transaction) => {
      await guard(before.station.id, beforeToken, transaction);
      await db.query(
        `INSERT INTO "Evses" VALUES (36,1,'75250-001',2,'MY*REX*E2',false);
        UPDATE "Connectors" SET "evseId"=36,"evseTypeConnectorId"=1 WHERE id=46`,
        { transaction },
      );
      await finish(before.station.id, plan.mode, transaction);
    });
    const after = await snapshot();
    expect(reviewMap(before, plan, after)).toEqual({ decision: 'MATCH', reasons: [] });
    for (const flag of ['pendingCommand', 'pendingDiscovery']) {
      expect(reviewMap({ ...before, [flag]: true }, plan, after).decision).toBe('HOLD');
    }
    const broken = structuredClone(after);
    broken.evses = broken.evses.filter((e: { id: number }) => e.id !== 36);
    expect(reviewMap(before, plan, broken).decision).toBe('HOLD');
    const rollback = {
      station: before.station,
      mode: 'SINGLE_VEHICLE',
      outlets: plan.outlets.map((o) => ({
        ...o,
        oldUid: o.uid,
        oldPublicId: o.publicId,
        uid: o.oldUid,
        publicId: o.oldPublicId,
      })),
    };
    const afterToken = await preview(before.station.id);
    await db.transaction(async (transaction) => {
      await guard(before.station.id, afterToken, transaction);
      await db.query(
        `UPDATE "Connectors" SET "evseId"=35,"evseTypeConnectorId"=2 WHERE id=46;
        UPDATE "Evses" SET removed=true WHERE id=36`,
        { transaction },
      );
      await finish(before.station.id, rollback.mode, transaction);
    });
    const restored = await snapshot();
    expect(reviewMap(after, rollback, restored)).toEqual({ decision: 'MATCH', reasons: [] });
    const dropped = {
      ...restored,
      evses: restored.evses.filter((e: { id: number }) => e.id !== 36),
    };
    expect(reviewMap(after, rollback, dropped).decision).toBe('HOLD');
    expect(restored.outlets).toEqual(before.outlets);
    expect(restored.history).toEqual(before.history);
  });

  describe('splitting a shared EVSE', () => {
    // EVSE 801 holds the connectors. Each edit runs in its own rolled-back transaction.
    const edit = async (
      change: string,
      {
        mode = 'SIMULTANEOUS',
        protocol = 'ocpp1.6',
        connectors = [901, 902],
      }: { mode?: string; protocol?: string; connectors?: number[] } = {},
    ) => {
      const transaction = await db.transaction();
      try {
        await db.query(
          `INSERT INTO "ChargingStations"(id,"tenantId","locationId",protocol)
             VALUES ('split',1,16,'${protocol}');
           INSERT INTO "Evses" VALUES (801,1,'split',1,'MY*REX*S1',false);
           ${connectors
             .map(
               (id, i) => `INSERT INTO "Connectors"
                 (id,"tenantId","stationId","evseId","connectorId","evseTypeConnectorId")
                 VALUES (${id},1,'split',801,${i + 1},${i + 1});`,
             )
             .join('')}`,
          { transaction },
        );
        const [{ snapshot }] = await db.query<{ snapshot: object }>(
          `SELECT snapshot FROM "StationTopologySnapshots" WHERE "tenantId"=1 AND "stationId"='split'`,
          { type: QueryTypes.SELECT, transaction },
        );
        await guard('split', snapshot, transaction);
        await db.query(change, { transaction });
        await finish('split', mode, transaction);
        return await db.query(
          `SELECT c.id, e."evseId" FROM "Connectors" c JOIN "Evses" e ON e.id=c."evseId"
           WHERE c."stationId"='split' ORDER BY c.id`,
          { type: QueryTypes.SELECT, transaction },
        );
      } finally {
        await transaction.rollback();
      }
    };
    const newEvse = (n: number) =>
      `INSERT INTO "Evses" VALUES (${800 + n},1,'split',${n},'MY*REX*S${n}',false);`;
    const move = (connector: number, n: number, address = 1) =>
      `UPDATE "Connectors" SET "evseId"=${800 + n},"evseTypeConnectorId"=${address} WHERE id=${connector};`;
    const retireOld = `UPDATE "Evses" SET removed=true WHERE id=801;`;
    const bothMoved = newEvse(2) + newEvse(3) + move(901, 2) + move(902, 3);
    const firstOutlet = 'First outlet must retain its EVSE UID';

    it('gives every connector a new EVSE when the old one is retired', async () => {
      expect(await edit(bothMoved + retireOld)).toEqual([
        { id: 901, evseId: 'MY*REX*S2' },
        { id: 902, evseId: 'MY*REX*S3' },
      ]);
    });

    it('accepts a connector added in the same split', async () => {
      const added = `${newEvse(4)}INSERT INTO "Connectors"
        (id,"tenantId","stationId","evseId","connectorId","evseTypeConnectorId")
        VALUES (903,1,'split',804,3,1);`;
      expect(await edit(bothMoved + retireOld + added)).toEqual([
        { id: 901, evseId: 'MY*REX*S2' },
        { id: 902, evseId: 'MY*REX*S3' },
        { id: 903, evseId: 'MY*REX*S4' },
      ]);
    });

    it('still accepts the previous gateway plan, where connector 1 keeps its EVSE', async () => {
      expect(await edit(newEvse(2) + move(902, 2))).toEqual([
        { id: 901, evseId: 'MY*REX*S1' },
        { id: 902, evseId: 'MY*REX*S2' },
      ]);
    });

    it('refuses to move the only connector of an EVSE', async () => {
      await expect(
        edit(newEvse(2) + move(901, 2) + retireOld, { connectors: [901] }),
      ).rejects.toThrow(firstOutlet);
    });

    it('refuses when the old EVSE stays active', async () => {
      await expect(edit(bothMoved)).rejects.toThrow(firstOutlet);
    });

    it('refuses when a connector is left on the old EVSE', async () => {
      await expect(edit(newEvse(2) + move(901, 2) + retireOld)).rejects.toThrow(firstOutlet);
    });

    it('refuses a new shared EVSE for one vehicle at a time', async () => {
      await expect(
        edit(newEvse(2) + move(901, 2, 1) + move(902, 2, 2) + retireOld, {
          mode: 'SINGLE_VEHICLE',
        }),
      ).rejects.toThrow(firstOutlet);
    });

    it('refuses a changed OCPP 2.0.1 address', async () => {
      await expect(edit(bothMoved + retireOld, { protocol: 'ocpp2.0.1' })).rejects.toThrow(
        'Existing OCPP 2.0.1 physical address changed',
      );
    });

    it('restores the previous check on the way down and replaces it in place on the way up', async () => {
      const current = await topologyCheck();
      expect(current.definition).not.toBe(previousDefinition);
      await fullSplit.down(db.getQueryInterface());
      try {
        expect(await topologyCheck()).toEqual({
          oid: current.oid,
          definition: previousDefinition,
        });
        await expect(edit(bothMoved + retireOld)).rejects.toThrow(firstOutlet);
      } finally {
        await fullSplit.up(db.getQueryInterface());
      }
      expect(await topologyCheck()).toEqual(current);
      expect(await edit(bothMoved + retireOld)).toHaveLength(2);
    });
  });

  (process.env.REX107_TEST_HASURA_PORT ? it : it.skip)(
    'loads ticket metadata consistently and traverses both parent relationships through GraphQL',
    async () => {
      const base = `http://127.0.0.1:${process.env.REX107_TEST_HASURA_PORT}`;
      async function post(path: string, body: object, headers: Record<string, string> = {}) {
        const response = await fetch(base + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok || result.errors) throw Error(JSON.stringify(result));
        return result;
      }
      const metadata = resolve(__dirname, '../../../Server/hasura-metadata/databases');
      const load = (file: string) => parse(readFileSync(resolve(metadata, file), 'utf8'));
      const source = load('databases.yaml')[0];
      const tables = [
        name,
        'StationConnectorDiscoveries',
        'StationTopologySnapshots',
        'ChargingStations',
        'Evses',
        'Connectors',
        'TenantPartnerLocationMappingChanges',
        'Locations',
        'TenantPartners',
      ].map((t) => {
        const filename = `public_${t}.yaml`;
        expect(load('default/tables/tables.yaml')).toContain(`!include ${filename}`);
        const definition = load('default/tables/' + filename);
        if (['Evses', 'Connectors'].includes(t)) return { table: definition.table };
        if (t === 'ChargingStations') {
          const permission = definition.select_permissions.find(
            (p: { role: string }) => p.role === 'user',
          );
          return {
            table: definition.table,
            select_permissions: [
              {
                ...permission,
                permission: { ...permission.permission, columns: ['id', 'tenantId'] },
              },
            ],
          };
        }
        if (!['Locations', 'TenantPartners'].includes(t)) return definition;
        // The disposable parents have only id. Load the exact relationship added by ticket 03.
        return {
          table: definition.table,
          array_relationships: definition.array_relationships.filter(
            (r: { name: string }) => r.name === name,
          ),
        };
      });
      await post('/v1/metadata', {
        type: 'replace_metadata',
        args: { version: 3, sources: [{ ...source, tables }] },
      });
      expect(
        await post('/v1/metadata', { type: 'get_inconsistent_metadata', args: {} }),
      ).toMatchObject({ is_consistent: true, inconsistent_objects: [] });
      const { data: roleSchema } = await post(
        '/v1/graphql',
        { query: `{__schema{queryType{fields{name}} mutationType{fields{name}}}}` },
        { 'x-hasura-role': 'user', 'x-hasura-tenant-id': '1' },
      );
      expect(roleSchema.__schema.queryType.fields).toContainEqual({ name: 'ChargingStations' });
      const rootFields = [
        ...roleSchema.__schema.queryType.fields,
        ...(roleSchema.__schema.mutationType?.fields ?? []),
      ].map((f: { name: string }) => f.name);
      expect(
        rootFields.filter((f: string) =>
          /StationTopology|StationConnectorDiscoveries|TenantPartnerLocation(MappingChanges|Verifications)|station_topology|queue_changed_partner_location/.test(
            f,
          ),
        ),
      ).toEqual([]);
      // Exercise the complete root mutation sequence, including SQL NULL on create.
      const create = (mode: string) =>
        post('/v1/graphql', {
          query: `mutation Create($mode:String!) {
          lock_station_topology(args:{tenant_id:1,station_id:"graphql-new",expected_snapshot:null}) { id }
          insert_ChargingStations_one(object:{tenantId:1,id:"graphql-new",locationId:16,protocol:"ocpp1.6"}) { id }
          insert_Evses_one(object:{tenantId:1,id:701,stationId:"graphql-new",evseTypeId:1,evseId:"MY*REX*G1"}) { id }
          insert_Connectors(objects:[
            {tenantId:1,stationId:"graphql-new",evseId:701,connectorId:1,evseTypeConnectorId:1},
            {tenantId:1,stationId:"graphql-new",evseId:701,connectorId:2,evseTypeConnectorId:2}
          ]) { affected_rows }
          check_station_topology(args:{tenant_id:1,station_id:"graphql-new",charging_mode:$mode}) { id }
        }`,
          variables: { mode },
        });
      const changes = () =>
        db.query(
          'SELECT "changeId" FROM "TenantPartnerLocationMappingChanges" WHERE "locationId"=16 ORDER BY "tenantPartnerId"',
          { type: QueryTypes.SELECT },
        );
      const oldChanges = await changes();
      await expect(create('SIMULTANEOUS')).rejects.toThrow();
      expect(await preview('graphql-new')).toBeNull();
      expect(await changes()).toEqual(oldChanges);
      expect((await create('SINGLE_VEHICLE')).data.check_station_topology).toEqual([
        { id: 'graphql-new' },
      ]);
      expect(await changes()).not.toEqual(oldChanges);
      const committed = await changes();
      await expect(create('SINGLE_VEHICLE')).rejects.toThrow();
      expect(await changes()).toEqual(committed);
      const snapshot = await preview('75250-001');
      const operation = `mutation CheckGuard($preview:jsonb!,$mode:String!){
        lock_station_topology(args:{tenant_id:1,station_id:"75250-001",expected_snapshot:$preview}) { id }
        check_station_topology(args:{tenant_id:1,station_id:"75250-001",charging_mode:$mode}) { id }
      }`;
      expect(
        (
          await post('/v1/graphql', {
            query: operation,
            variables: { preview: snapshot, mode: 'SINGLE_VEHICLE' },
          })
        ).data.check_station_topology,
      ).toEqual([{ id: '75250-001' }]);
      await expect(
        post('/v1/graphql', {
          query: operation,
          variables: { preview: snapshot, mode: 'SIMULTANEOUS' },
        }),
      ).rejects.toThrow();
      const id = randomUUID();
      await enqueue(id);
      const query = `{ Locations_by_pk(id:16) { ${name} { requestId TenantPartner { id } } }
                     TenantPartners_by_pk(id:1) { ${name} { status Location { id } } } }`;
      expect((await post('/v1/graphql', { query })).data).toEqual({
        Locations_by_pk: { [name]: [{ requestId: id, TenantPartner: { id: 1 } }] },
        TenantPartners_by_pk: { [name]: [{ status: 'PENDING', Location: { id: 16 } }] },
      });
    },
  );
});
