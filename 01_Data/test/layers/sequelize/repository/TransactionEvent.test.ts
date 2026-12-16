// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BootstrapConfig,
  CrudRepository,
  DEFAULT_TENANT_ID,
  OCPP1_6,
  OCPP2_0_1,
} from '@citrineos/base';
import { Sequelize } from 'sequelize-typescript';
import { SequelizeTransactionEventRepository } from '../../../../src/layers/sequelize/repository/TransactionEvent';
import {
  MeterValue,
  StartTransaction,
  Transaction,
  TransactionEvent,
} from '../../../../src/layers/sequelize/model/TransactionEvent';
import { IChargingStationSequenceRepository } from '../../../../src/interfaces';

type AnyMock = jest.Mock<(...args: any[]) => any>;

const whMeterValue = (timestamp: string, value: number) =>
  ({
    timestamp,
    sampledValue: [
      {
        measurand: 'Energy.Active.Import.Register',
        unitOfMeasure: { unit: 'Wh' },
        value,
      },
    ],
    save: jest.fn(async () => undefined),
  }) as unknown as MeterValue;

const stationId = '12300-007';

function buildRepository(overrides: {
  transaction?: object;
  meterValue?: object;
  startTransaction?: object;
  connector?: object;
  authorization?: object;
  station?: object;
  chargingStationSequence?: object;
}) {
  const sequelize = {
    query: jest.fn(async (sql: string) =>
      sql.includes('to_regclass') ? [[{ installed: true }]] : [],
    ),
    transaction: async (callback: (t: object) => Promise<unknown>) => callback({}),
  } as unknown as Sequelize;
  return new SequelizeTransactionEventRepository(
    {} as BootstrapConfig,
    undefined,
    undefined,
    sequelize,
    (overrides.transaction ?? {}) as CrudRepository<Transaction>,
    (overrides.authorization ?? {}) as any,
    (overrides.station ?? {}) as any,
    {} as any,
    (overrides.meterValue ?? {}) as CrudRepository<MeterValue>,
    (overrides.startTransaction ?? {}) as CrudRepository<StartTransaction>,
    {} as any,
    (overrides.connector ?? {}) as any,
    (overrides.chargingStationSequence ?? {}) as IChargingStationSequenceRepository,
  );
}

describe('SequelizeTransactionEventRepository.updateTransactionByMeterValues (OCPP 1.6)', () => {
  const transactionId = 1749;
  let transactionUpdate: AnyMock;

  function repositoryWith(meterStart: unknown, stored: MeterValue[]) {
    transactionUpdate = jest.fn(async () => undefined);
    const transaction = {
      id: 10,
      transactionId: transactionId.toString(),
      tariffId: null,
      meterStart,
      update: transactionUpdate,
    } as unknown as Transaction;
    return buildRepository({
      transaction: { readOnlyOneByQuery: jest.fn(async () => transaction) },
      meterValue: { emit: jest.fn(), readAllByQuery: jest.fn(async () => stored) },
    });
  }

  it('measures from the transaction meterStart (staging session 1749: 5 kWh, not 0)', async () => {
    const repository = repositoryWith(0, [
      whMeterValue('2026-12-09T05:15:30Z', 5000),
      whMeterValue('2026-12-09T05:15:40Z', 5000),
    ]);

    await repository.updateTransactionByMeterValues(
      DEFAULT_TENANT_ID,
      [whMeterValue('2026-12-09T05:15:40Z', 5000)],
      stationId,
      transactionId,
    );

    expect(transactionUpdate).toHaveBeenCalledWith({ totalKwh: 5 });
  });

  it('reads a DECIMAL meterStart returned as a string', async () => {
    const repository = repositoryWith('1', [
      whMeterValue('2026-12-09T05:15:30Z', 1500),
      whMeterValue('2026-12-09T05:15:40Z', 3000),
    ]);

    await repository.updateTransactionByMeterValues(
      DEFAULT_TENANT_ID,
      [whMeterValue('2026-12-09T05:15:40Z', 3000)],
      stationId,
      transactionId,
    );

    expect(transactionUpdate).toHaveBeenCalledWith({ totalKwh: 2 });
  });

  it('persists the first register reading as meterStart when the transaction has none', async () => {
    const repository = repositoryWith(null, [
      whMeterValue('2026-12-09T05:15:30Z', 1500),
      whMeterValue('2026-12-09T05:15:40Z', 3000),
    ]);

    await repository.updateTransactionByMeterValues(
      DEFAULT_TENANT_ID,
      [whMeterValue('2026-12-09T05:15:40Z', 3000)],
      stationId,
      transactionId,
    );

    expect(transactionUpdate).toHaveBeenCalledWith({ totalKwh: 1.5, meterStart: 1.5 });
  });
});

describe('SequelizeTransactionEventRepository.createTransactionByStartTransaction (OCPP 1.6)', () => {
  let transactionBuild: jest.SpiedFunction<typeof Transaction.build>;
  let startTransactionBuild: jest.SpiedFunction<typeof StartTransaction.build>;

  beforeEach(() => {
    const newTransaction: any = { id: 10, reload: jest.fn(async () => undefined) };
    newTransaction.save = jest.fn(async () => newTransaction);
    transactionBuild = jest
      .spyOn(Transaction, 'build')
      .mockReturnValue(newTransaction as unknown as Transaction);
    const startEvent = { save: jest.fn(async () => startEvent) };
    startTransactionBuild = jest
      .spyOn(StartTransaction, 'build')
      .mockReturnValue(startEvent as unknown as StartTransaction);
  });

  afterEach(() => {
    transactionBuild.mockRestore();
    startTransactionBuild.mockRestore();
  });

  it('stores StartTransaction.meterStart (Wh) on the transaction in kWh', async () => {
    const repository = buildRepository({
      connector: {
        readOnlyOneByQuery: jest.fn(async () => ({ id: 3, evseId: 2, tariffs: [] })),
      },
      authorization: { readOnlyOneByQuery: jest.fn(async () => undefined) },
      chargingStationSequence: { getNextSequenceValue: jest.fn(async () => 1749) },
      station: { readOnlyOneByQuery: jest.fn(async () => ({ locationId: 1 })) },
      startTransaction: { emit: jest.fn() },
      transaction: { emit: jest.fn() },
    });

    await repository.createTransactionByStartTransaction(
      DEFAULT_TENANT_ID,
      {
        connectorId: 1,
        idTag: 'TAG',
        meterStart: 1000,
        timestamp: '2026-12-09T05:15:00Z',
      } as OCPP1_6.StartTransactionRequest,
      stationId,
    );

    expect(transactionBuild).toHaveBeenCalledWith(expect.objectContaining({ meterStart: 1 }));
  });
});

describe('SequelizeTransactionEventRepository.createOrUpdateTransactionByTransactionEventAndStationId (OCPP 2.0.1)', () => {
  let transactionEventBuild: jest.SpiedFunction<typeof TransactionEvent.build>;
  let transactionUpdate: AnyMock;

  beforeEach(() => {
    const event = {
      id: 7,
      save: jest.fn(async () => event),
      reload: jest.fn(async () => undefined),
    };
    transactionEventBuild = jest
      .spyOn(TransactionEvent, 'build')
      .mockReturnValue(event as unknown as TransactionEvent);
  });

  afterEach(() => {
    transactionEventBuild.mockRestore();
  });

  function repositoryWith(meterStart: unknown, stored: MeterValue[]) {
    const existingTransaction: any = {
      id: 10,
      transactionId: 'tx-1',
      evseId: 1,
      connectorId: 1,
      tariffId: null,
      authorizationId: 1,
      meterStart,
      reload: jest.fn(async () => undefined),
    };
    transactionUpdate = jest.fn(async () => existingTransaction);
    existingTransaction.update = transactionUpdate;
    return buildRepository({
      transaction: {
        readOnlyOneByQuery: jest.fn(async () => existingTransaction),
        emit: jest.fn(),
      },
      meterValue: { emit: jest.fn(), readAllByQuery: jest.fn(async () => stored) },
    });
  }

  const updatedEvent = {
    eventType: OCPP2_0_1.TransactionEventEnumType.Updated,
    timestamp: '2026-12-09T05:15:40Z',
    triggerReason: OCPP2_0_1.TriggerReasonEnumType.MeterValuePeriodic,
    seqNo: 1,
    transactionInfo: { transactionId: 'tx-1' },
  } as OCPP2_0_1.TransactionEventRequest;

  it('persists the first register reading as meterStart and measures from it', async () => {
    const repository = repositoryWith(null, [
      whMeterValue('2026-12-09T05:15:30Z', 1500),
      whMeterValue('2026-12-09T05:15:40Z', 3000),
    ]);

    await repository.createOrUpdateTransactionByTransactionEventAndStationId(
      DEFAULT_TENANT_ID,
      updatedEvent,
      stationId,
    );

    expect(transactionUpdate).toHaveBeenLastCalledWith(
      { totalKwh: 1.5, meterStart: 1.5 },
      expect.anything(),
    );
  });

  it('measures from a meterStart that is already set', async () => {
    const repository = repositoryWith(1, [
      whMeterValue('2026-12-09T05:15:30Z', 1500),
      whMeterValue('2026-12-09T05:15:40Z', 3000),
    ]);

    await repository.createOrUpdateTransactionByTransactionEventAndStationId(
      DEFAULT_TENANT_ID,
      updatedEvent,
      stationId,
    );

    expect(transactionUpdate).toHaveBeenLastCalledWith({ totalKwh: 2 }, expect.anything());
  });
});
