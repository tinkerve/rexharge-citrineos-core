// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { expect, jest } from '@jest/globals';
import { DataTypes, QueryInterface } from 'sequelize';
import { getAttributes } from 'sequelize-typescript';
import { Transaction } from '../../src/layers/sequelize/model/TransactionEvent';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const migration = require('../../../migrations/20261210000000-add-meter-start-to-transactions');

describe('migration 20261210000000-add-meter-start-to-transactions', () => {
  const queryInterface = () =>
    ({
      addColumn: jest.fn(async () => undefined),
      removeColumn: jest.fn(async () => undefined),
    }) as unknown as jest.Mocked<QueryInterface>;

  it('adds a nullable DECIMAL meterStart column to Transactions', async () => {
    const qi = queryInterface();

    await migration.up(qi);

    expect(qi.addColumn).toHaveBeenCalledWith('Transactions', 'meterStart', {
      type: DataTypes.DECIMAL,
      allowNull: true,
    });
  });

  it('removes the meterStart column on down', async () => {
    const qi = queryInterface();

    await migration.down(qi);

    expect(qi.removeColumn).toHaveBeenCalledWith('Transactions', 'meterStart');
  });
});

describe('Transaction model', () => {
  it('maps meterStart to a DECIMAL column', () => {
    const attributes = getAttributes(Transaction.prototype);

    expect(attributes.meterStart).toBeDefined();
    expect(attributes.meterStart.type).toBe(DataTypes.DECIMAL);
  });
});
