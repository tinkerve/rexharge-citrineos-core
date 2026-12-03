// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { DataTypes, QueryInterface } from 'sequelize';

/**
 * One row per OCPI partner and location: what the partner should see
 * (wantedState), what it was last sent successfully (deliveredState), and how
 * the last attempt went. Written by the OCPI CPO; read by the admin web.
 *
 * A row outlives its TenantPartnerLocations assignment: unassigning turns
 * wantedState to REMOVED, so a removal that has not reached the partner stays
 * visible and is retried.
 */
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    await queryInterface.createTable('TenantPartnerLocationDeliveries', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      tenantPartnerId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: 'TenantPartners', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      locationId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: 'Locations', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      // SHOWN or REMOVED: what the partner should hold.
      wantedState: {
        type: DataTypes.STRING(16),
        allowNull: false,
      },
      // SHOWN, REMOVED, or null when nothing was ever delivered.
      deliveredState: {
        type: DataTypes.STRING(16),
        allowNull: true,
      },
      lastAttemptAt: { type: DataTypes.DATE, allowNull: true },
      lastDeliveredAt: { type: DataTypes.DATE, allowNull: true },
      // Null after a success; the reason of the last failed attempt otherwise.
      lastError: { type: DataTypes.TEXT, allowNull: true },
      // Failed pushes in a row; drives the sweep's growing wait.
      failedAttempts: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      // The sweep leaves the row alone until then; null means due now.
      nextAttemptAt: { type: DataTypes.DATE, allowNull: true },
      // Set by the admin web to ask for a send now.
      retryRequestedAt: { type: DataTypes.DATE, allowNull: true },
      // A sender holds the row until then, so two never push it at once.
      lockedUntil: { type: DataTypes.DATE, allowNull: true },
      // Which sender holds the lease; its writes require it.
      lockedBy: { type: DataTypes.STRING(64), allowNull: true },
      createdAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updatedAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    await queryInterface.addConstraint('TenantPartnerLocationDeliveries', {
      fields: ['tenantPartnerId', 'locationId'],
      type: 'unique',
      name: 'TenantPartnerLocationDeliveries_tenantPartnerId_locationId_key',
    });

    await queryInterface.sequelize.query(`
      ALTER TABLE "TenantPartnerLocationDeliveries"
        ADD CONSTRAINT "TenantPartnerLocationDeliveries_wantedState_check"
          CHECK ("wantedState" IN ('SHOWN', 'REMOVED')),
        ADD CONSTRAINT "TenantPartnerLocationDeliveries_deliveredState_check"
          CHECK ("deliveredState" IS NULL OR "deliveredState" IN ('SHOWN', 'REMOVED'));
    `);

    await queryInterface.addIndex('TenantPartnerLocationDeliveries', ['locationId'], {
      name: 'TenantPartnerLocationDeliveries_locationId_index',
    });
  },

  down: async (queryInterface: QueryInterface) => {
    await queryInterface.dropTable('TenantPartnerLocationDeliveries');
  },
};
