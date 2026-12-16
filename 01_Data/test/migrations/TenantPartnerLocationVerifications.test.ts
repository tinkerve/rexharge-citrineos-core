// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryInterface } from 'sequelize';
import { parse } from 'yaml';
import migration = require('../../../migrations/20261215000000-create-tenant-partner-location-verifications');

const table = 'TenantPartnerLocationVerifications';
const metadata = resolve(__dirname, '../../../Server/hasura-metadata/databases/default/tables');
const readMetadata = (name: string) => parse(readFileSync(resolve(metadata, name), 'utf8'));

describe(table, () => {
  it('creates a uniquely addressable partner/location row and lookup index atomically', async () => {
    const transaction = {};
    const query = jest.fn();
    const addIndex = jest.fn();
    const qi = {
      sequelize: { transaction: (run: (tx: object) => Promise<void>) => run(transaction), query },
      addIndex,
    };

    await migration.up(qi as unknown as QueryInterface);

    const [[ddl, options]] = query.mock.calls;
    expect(options.transaction).toBe(transaction);
    expect(ddl).toContain(`CREATE TABLE "${table}"`);
    expect(ddl).toContain('PRIMARY KEY ("tenantPartnerId", "locationId")');
    expect(ddl).toContain('"tenantPartnerId" integer NOT NULL REFERENCES "TenantPartners"(id)');
    expect(ddl).toContain('"locationId" integer NOT NULL REFERENCES "Locations"(id)');
    expect(addIndex).toHaveBeenCalledWith(table, ['locationId'], { transaction });
  });

  it('drops only the verification table on rollback', async () => {
    const dropTable = jest.fn();
    await migration.down({ dropTable } as unknown as QueryInterface);
    expect(dropTable.mock.calls).toEqual([[table]]);
  });

  it('tracks the table for trusted server access without granting application roles raw CRUD', () => {
    expect(
      readMetadata('tables.yaml').filter(
        (file: string) => file === `!include public_${table}.yaml`,
      ),
    ).toHaveLength(1);
    expect(readMetadata(`public_${table}.yaml`)).toEqual({
      table: { name: table, schema: 'public' },
      object_relationships: [
        { name: 'Location', using: { foreign_key_constraint_on: 'locationId' } },
        { name: 'TenantPartner', using: { foreign_key_constraint_on: 'tenantPartnerId' } },
      ],
    });
  });

  it.each([
    ['TenantPartners', 'tenantPartnerId'],
    ['Locations', 'locationId'],
  ])('exposes the verification rows on %s', (parent, column) => {
    expect(readMetadata(`public_${parent}.yaml`).array_relationships).toContainEqual({
      name: table,
      using: { foreign_key_constraint_on: { column, table: { name: table, schema: 'public' } } },
    });
  });
});
