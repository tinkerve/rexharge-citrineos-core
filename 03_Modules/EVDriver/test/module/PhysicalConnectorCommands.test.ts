// SPDX-License-Identifier: Apache-2.0
import 'reflect-metadata';
import fastify from 'fastify';
import { EVDriverOcpp16Api } from '../../src/module/1.6/MessageApi';
import { EVDriverOcpp201Api } from '../../src/module/2.0.1/MessageApi';
import { EVDriverModule } from '../../src/module/module';

describe('Core physical command boundary', () => {
  const sendCall = jest.fn(async () => ({ success: true }));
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
  const holdStationCommand = jest.fn();
  const module = {
    sendStationCommand: EVDriverModule.prototype.sendStationCommand,
    _locationRepository: { holdStationCommand, releaseStationCommand: jest.fn() },
    sendCall,
    config: { modules: { evdriver: { endpointPrefix: 'evdriver' } }, util: {} },
  } as unknown as EVDriverModule;
  beforeAll(async () => {
    new EVDriverOcpp16Api(module, server);
    new EVDriverOcpp201Api(module, server);
    await server.ready();
  });
  afterAll(async () => {
    await server.close();
  });
  it.each([
    ['1.6', 'remoteStartTransaction', { connectorId: 2, idTag: 'TEST' }],
    ['1.6', 'unlockConnector', { connectorId: 1 }],
    [
      '2.0.1',
      'requestStartTransaction',
      { evseId: 2, remoteStartId: 1, idToken: { idToken: 'TEST', type: 'Central' } },
    ],
    ['2.0.1', 'unlockConnector', { evseId: 2, connectorId: 1 }],
  ] as const)(
    'delivers the resolved %s %s physical address to the specified station',
    async (version, action, payload) => {
      sendCall.mockClear();
      const response = await server.inject({
        method: 'POST',
        url: `/ocpp/${version}/evdriver/${action}?identifier=75250-001&tenantId=7`,
        payload,
      });
      expect(response.statusCode).toBe(200);
      expect(sendCall.mock.calls).toEqual([
        [
          '75250-001',
          7,
          'ocpp' + version,
          action[0].toUpperCase() + action.slice(1),
          payload,
          undefined,
          expect.any(String),
          'csms',
          expect.any(Function),
        ],
      ]);
    },
  );
  it('rejects a stale public assignment before the station dispatcher is called', async () => {
    sendCall.mockClear();
    holdStationCommand.mockRejectedValueOnce(new Error('stale assignment'));
    const response = await server.inject({
      method: 'POST',
      url: '/ocpp/1.6/evdriver/unlockConnector?identifier=75250-001&tenantId=7&expectedLocationId=16&expectedEvseUid=75250-001::35&expectedConnectorRowId=46&expectedTenantPartnerId=2',
      payload: { connectorId: 2 },
    });
    expect(response.json()).toMatchObject([{ success: false }]);
    expect(holdStationCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expected: {
          expectedLocationId: 16,
          expectedEvseUid: '75250-001::35',
          expectedConnectorRowId: 46,
          expectedTenantPartnerId: 2,
        },
      }),
    );
    expect(sendCall).not.toHaveBeenCalled();
  });
});
