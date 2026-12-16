// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { QueryInterface } from 'sequelize';

export = {
  up: async (qi: QueryInterface) => {
    await qi.sequelize.query(
      `ALTER TYPE "enum_Connectors_status" ADD VALUE IF NOT EXISTS 'Unknown'`,
    );
  },

  down: async () => {
    // PostgreSQL cannot drop a single enum label. Retain it so existing
    // connectors remain readable and rollback never rewrites their status.
  },
};
