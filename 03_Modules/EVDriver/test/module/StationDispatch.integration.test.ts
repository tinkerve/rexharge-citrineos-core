// SPDX-License-Identifier: Apache-2.0
import 'reflect-metadata';
import fastify from 'fastify';
import { QueryTypes } from 'sequelize';
import { BootstrapConfig } from '@citrineos/base';
import { Sequelize, sequelize } from '@citrineos/data';
import { EVDriverOcpp16Api } from '../../src/module/1.6/MessageApi';
import { EVDriverOcpp201Api } from '../../src/module/2.0.1/MessageApi';
import { EVDriverModule } from '../../src/module/module';

const database = process.env.REX107_TEST_DB;
(database ? describe : describe.skip)('REST to station queue with PostgreSQL guards', () => {
  const server = fastify({
    ajv: {
      customOptions: {
        strict: false,
        removeAdditional: 'all',
        useDefaults: true,
        coerceTypes: 'array',
      },
    },
  });
  let db: Sequelize;
  const sendRequest = jest.fn();
  const get = jest.fn();
  const driver = Object.create(EVDriverModule.prototype);
  beforeAll(async () => {
    if (!database || !/^verification_[a-f0-9]{32}$/.test(database))
      throw Error('Expected disposable database');
    db = new Sequelize(database, 'postgres', process.env.REX107_TEST_PASSWORD, {
      dialect: 'postgres',
      host: '127.0.0.1',
      port: Number(process.env.REX107_TEST_PG_PORT),
      logging: false,
    });
    await db.query(`INSERT INTO "ChargingStations" VALUES ('dispatch',1,16,'ocpp1.6');
      INSERT INTO "Evses" VALUES (901,1,'dispatch',11,'MY*REX*D1',false),(902,1,'dispatch',22,'MY*REX*D2',false);
      INSERT INTO "Connectors"(id,"tenantId","stationId","evseId","connectorId","evseTypeConnectorId",status)
        VALUES (911,1,'dispatch',901,1,1,'Available'),(912,1,'dispatch',902,2,1,'Available')`);
    Object.assign(driver, {
      _config: { modules: { evdriver: { endpointPrefix: 'evdriver' } }, util: {} },
      _locationRepository: new sequelize.SequelizeLocationRepository(
        {} as BootstrapConfig,
        undefined,
        db,
      ),
      _cache: { get },
      _sender: { sendRequest },
      _logger: { error: jest.fn(), debug: jest.fn() },
    });
    new EVDriverOcpp16Api(driver, server);
    new EVDriverOcpp201Api(driver, server);
    await server.ready();
  });
  afterAll(async () => {
    await server.close();
    await db?.close();
  });
  const holds = () =>
    db.query(`SELECT id FROM "StationCommandHolds" WHERE "stationId"='dispatch'`, {
      type: QueryTypes.SELECT,
    });
  const address =
    'identifier=dispatch&tenantId=1&expectedLocationId=16&expectedEvseUid=dispatch%3A%3A902&expectedConnectorRowId=912';
  const partner = address + '&expectedTenantPartnerId=1';
  async function post(path: string, payload: object, query = partner) {
    const response = await server.inject({
      method: 'POST',
      url: '/ocpp/' + path + '?' + query,
      payload,
    });
    expect(response.statusCode).toBe(200);
    return response.json();
  }
  beforeEach(async () => {
    sendRequest.mockReset().mockResolvedValue({ success: true });
    get.mockReset().mockResolvedValue(JSON.stringify({ protocol: 'ocpp1.6' }));
    await db.query(`DELETE FROM "StationCommandHolds" WHERE "stationId"='dispatch';
      UPDATE "ChargingStations" SET protocol='ocpp1.6' WHERE id='dispatch'`);
  });
  it('sweeps only a confirmed exact hold under the station lock', async () => {
    const recover = require('../../../../Server/test/rex-107/recover-command.cjs');
    const inspect = (selection?: object) => recover(db, 1, 'dispatch', selection);
    const path = '1.6/evdriver/remoteStartTransaction';
    await post(path, { connectorId: 2, idTag: 'TEST' });
    await post(path, { connectorId: 2, idTag: 'TEST' });
    const rows = await inspect();
    expect(rows).toHaveLength(2);
    const first = { ...rows[0], terminal: true };
    await expect(inspect(rows[0])).rejects.toThrow();
    await expect(inspect({ ...first, requestedAt: 'stale' })).rejects.toThrow();
    await expect(recover(db, 2, 'dispatch', first)).rejects.toThrow();
    expect(await inspect(first)).toEqual([{ id: first.id }]);
    await expect(inspect(first)).rejects.toThrow();
    expect(await holds()).toEqual([{ id: rows[1].id }]);
  });
  it('preserves addressed starts on reserved plugs', async () => {
    await db.query(`UPDATE "Connectors" SET status='Reserved' WHERE id=912`);
    try {
      expect(
        await post('1.6/evdriver/remoteStartTransaction', { connectorId: 2, idTag: 'TEST' }),
      ).toMatchObject([{ success: true }]);
    } finally {
      await db.query(`UPDATE "Connectors" SET status='Available' WHERE id=912`);
    }
  });
  it('keeps existing app starts before migration 0003 and refuses unresolved partner assignments', async () => {
    await db.query('ALTER TABLE "StationCommandHolds" RENAME TO "HiddenHolds"');
    try {
      const path = '1.6/evdriver/remoteStartTransaction';
      const body = { connectorId: 2, idTag: 'TEST' };
      expect(await post(path, body, 'identifier=dispatch&tenantId=1')).toMatchObject([
        { success: true },
      ]);
      expect(await post(path, body)).toMatchObject([{ success: false }]);
      expect(sendRequest).toHaveBeenCalledTimes(1);
    } finally {
      await db.query('ALTER TABLE "HiddenHolds" RENAME TO "StationCommandHolds"');
    }
  });
  it('permits charger choice only on one shared EVSE and rechecks the assignment', async () => {
    const path = '1.6/evdriver/remoteStartTransaction';
    const body = { idTag: 'TEST' };
    const wide = partner
      .replace('902', '901')
      .replace('expectedConnectorRowId=912', 'expectedStationWide=true');
    expect(await post(path, body, wide)).toMatchObject([{ success: false }]);
    try {
      await db.query(`UPDATE "Connectors" SET "evseId"=901,"evseTypeConnectorId"=2 WHERE id=912;
        UPDATE "Evses" SET removed=true WHERE id=902`);
      expect(await post(path, body, wide.replace('PartnerId=1', 'PartnerId=4'))).toMatchObject([
        { success: false },
      ]);
      expect(await post(path, { ...body, connectorId: 1 }, wide)).toMatchObject([
        { success: false },
      ]);
      expect(await post(path, body, wide)).toMatchObject([{ success: true }]);
      expect(sendRequest).toHaveBeenCalledTimes(1);
      expect(await holds()).toHaveLength(1);
    } finally {
      await db.query(`UPDATE "Evses" SET removed=false WHERE id=902;
        UPDATE "Connectors" SET "evseId"=902,"evseTypeConnectorId"=1 WHERE id=912`);
    }
  });
  it('rejects incomplete, revoked, stale and cross-tenant targets before enqueue', async () => {
    for (const query of [
      address,
      address + '&expectedTenantPartnerId=4',
      partner.replace('902', '901'),
      partner.replace('tenantId=1', 'tenantId=2'),
    ]) {
      expect(await post('1.6/evdriver/unlockConnector', { connectorId: 2 }, query)).toMatchObject([
        { success: false },
      ]);
    }
    expect(sendRequest).not.toHaveBeenCalled();
    expect(await holds()).toEqual([]);
  });
  it.each([
    [
      '1.6',
      'remoteStartTransaction',
      { connectorId: 2, idTag: 'TEST' },
      '_handleRemoteStartTransaction',
    ],
    ['1.6', 'unlockConnector', { connectorId: 2 }, '_handleOcpp16UnlockConnector'],
    [
      '2.0.1',
      'requestStartTransaction',
      { evseId: 22, remoteStartId: 12, idToken: { idToken: 'TEST', type: 'Central' } },
      '_handleRequestStartTransaction',
    ],
    ['2.0.1', 'unlockConnector', { evseId: 22, connectorId: 1 }, '_handleUnlockConnector'],
  ] as const)(
    'correlates %s %s with the hold until a definitive response',
    async (version, action, payload, handler) => {
      const protocol = 'ocpp' + version;
      get.mockResolvedValue(JSON.stringify({ protocol }));
      await db.query(`UPDATE "ChargingStations" SET protocol=$1 WHERE id='dispatch'`, {
        bind: [protocol],
      });
      const path = version + '/evdriver/' + action;
      const wrong = version === '1.6' ? { ...payload, connectorId: 1 } : { ...payload, evseId: 11 };
      expect(await post(path, wrong)).toMatchObject([{ success: false }]);
      expect(await post(path, payload)).toMatchObject([{ success: true }]);
      expect(sendRequest).toHaveBeenCalledTimes(1);
      const message = sendRequest.mock.calls[0][0];
      expect(message).toMatchObject({
        protocol,
        payload,
        context: { tenantId: 1, stationId: 'dispatch' },
      });
      expect(await holds()).toEqual([{ id: message.context.correlationId }]);
      await driver[handler]({
        ...message,
        payload: { status: action === 'unlockConnector' ? 'Unlocked' : 'Rejected' },
      });
      expect(await holds()).toEqual([]);
    },
  );
  it('rejects a start queued behind a regroup that moves the requested connector', async () => {
    const edit = await db.transaction();
    try {
      await db.query(
        `SELECT * FROM lock_station_topology(1,'dispatch',
        (SELECT snapshot FROM "StationTopologySnapshots" WHERE "stationId"='dispatch'))`,
        { transaction: edit },
      );
      await db.query(
        `UPDATE "Connectors" SET "evseId"=901,"evseTypeConnectorId"=2 WHERE id=912;
        UPDATE "Evses" SET removed=true WHERE id=902`,
        { transaction: edit },
      );
      const waiting = post('1.6/evdriver/remoteStartTransaction', {
        connectorId: 2,
        idTag: 'TEST',
      });
      await db.query(`SELECT * FROM check_station_topology(1,'dispatch','SINGLE_VEHICLE')`, {
        transaction: edit,
      });
      await edit.commit();
      expect(await waiting).toMatchObject([{ success: false }]);
      expect(sendRequest).not.toHaveBeenCalled();
      expect(await holds()).toEqual([]);
    } finally {
      if (!(edit as typeof edit & { finished?: string }).finished) await edit.rollback();
      await db.query(`UPDATE "Evses" SET removed=false WHERE id=902;
        UPDATE "Connectors" SET "evseId"=902,"evseTypeConnectorId"=1 WHERE id=912`);
    }
  });
  it('retains the hold if the sender throws after a possible dispatch', async () => {
    sendRequest.mockRejectedValueOnce(new Error('broker disconnected'));
    const response = await server.inject({
      method: 'POST',
      url: '/ocpp/1.6/evdriver/unlockConnector?' + partner,
      payload: { connectorId: 2 },
    });
    expect(response.statusCode).toBe(500);
    expect(await holds()).toEqual([{ id: sendRequest.mock.calls[0][0].context.correlationId }]);
  });
  it('clears an unrouted local command but retains an uncertain broker outcome', async () => {
    const path = '1.6/evdriver/unlockConnector';
    get.mockResolvedValueOnce(null);
    expect(await post(path, { connectorId: 2 }, 'identifier=dispatch&tenantId=1')).toMatchObject([
      { success: false },
    ]);
    expect(await holds()).toEqual([]);
    get.mockRejectedValueOnce(new Error('cache unavailable')).mockResolvedValueOnce('{');
    for (let i = 0; i < 2; i++) {
      expect(await post(path, { connectorId: 2 })).toMatchObject([{ success: false }]);
      expect(await holds()).toEqual([]);
    }
    expect(sendRequest).not.toHaveBeenCalled();
    sendRequest.mockResolvedValueOnce({ success: false });
    expect(await post(path, { connectorId: 2 })).toMatchObject([{ success: false }]);
    expect(await holds()).toHaveLength(1);
  });
});
