// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { DataTypes, QueryInterface } from 'sequelize';

// Register reading at transaction start, in kWh (same column as upstream citrineos-core
// 20260204120000-add-meter-start-to-transactions). In-session totalKwh is measured from it.
// OCPP 1.6 sets it from StartTransaction.meterStart / 1000; otherwise it is filled from the
// first register meter value. Nullable: existing rows stay NULL and are filled on the next
// meter value.
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    await queryInterface.addColumn('Transactions', 'meterStart', {
      type: DataTypes.DECIMAL,
      allowNull: true,
    });
  },

  down: async (queryInterface: QueryInterface) => {
    await queryInterface.removeColumn('Transactions', 'meterStart');
  },
};
