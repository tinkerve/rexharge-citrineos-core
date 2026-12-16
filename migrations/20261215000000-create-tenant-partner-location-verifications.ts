// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { QueryInterface } from 'sequelize';

// SQL NULL is allowed for an absent observation. JSON null and partial mappings
// cannot serve as receiver evidence. Keep duplicate identifiers for comparison.
function mappingCheck(column: '"expectedMapping"' | '"observedMapping"'): string {
  return `CHECK (${column} IS NULL OR (
    jsonb_typeof(${column}->'locationId') IS NOT DISTINCT FROM 'string'
    AND jsonb_typeof(${column}->'evses') IS NOT DISTINCT FROM 'array'
    AND NOT jsonb_path_exists(${column}, '$.evses[*] ? (
      @.type() != "object" || !exists(@.uid) || @.uid.type() != "string"
      || !exists(@.evse_id) || (@.evse_id.type() != "string" && @.evse_id.type() != "null")
      || !exists(@.connectorIds) || @.connectorIds.type() != "array"
    )')
    AND NOT jsonb_path_exists(${column}, '$.evses[*].connectorIds[*] ? (@.type() != "string")')
  ))`;
}

export = {
  up: async (queryInterface: QueryInterface) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        `CREATE TABLE "TenantPartnerLocationVerifications" (
          "tenantPartnerId" integer NOT NULL REFERENCES "TenantPartners"(id) ON DELETE CASCADE,
          "locationId" integer NOT NULL REFERENCES "Locations"(id) ON DELETE CASCADE,
          PRIMARY KEY ("tenantPartnerId", "locationId"),
          "requestId" uuid NOT NULL,
          "requestedAt" timestamptz NOT NULL DEFAULT now(),
          "expectedRevision" text NOT NULL CHECK ("expectedRevision" ~ '^[0-9a-f]{64}$'),
          "expectedMapping" jsonb NOT NULL ${mappingCheck('"expectedMapping"')},
          status text NOT NULL DEFAULT 'PENDING'
            CHECK (status IN ('PENDING', 'VERIFIED', 'MISMATCHED', 'FAILED', 'AWAITING_PARTNER_EVIDENCE')),
          "checkedAt" timestamptz,
          "observedMapping" jsonb ${mappingCheck('"observedMapping"')},
          differences jsonb CHECK (
            jsonb_typeof(differences) = 'array' AND NOT jsonb_path_exists(differences,
              '$[*] ? (@.type() != "object" || !exists(@.path) || @.path.type() != "string"
                       || !exists(@.expected) || !exists(@.observed))')
          ),
          "httpStatus" integer CHECK ("httpStatus" BETWEEN 100 AND 599),
          "ocpiStatusCode" integer,
          "receiverRequestId" varchar(128),
          "reasonCode" varchar(64) CHECK ("reasonCode" ~ '^[A-Z][A-Z0-9_]*$'),
          CHECK ((status = 'PENDING') = ("checkedAt" IS NULL)),
          CHECK (status <> 'PENDING' OR
            ("observedMapping" IS NULL AND differences IS NULL AND "reasonCode" IS NULL
             AND "httpStatus" IS NULL AND "ocpiStatusCode" IS NULL AND "receiverRequestId" IS NULL)),
          CHECK (status <> 'VERIFIED' OR
            ("observedMapping" IS NOT NULL AND "observedMapping" = "expectedMapping"
             AND differences IS NOT NULL AND differences = '[]'::jsonb)),
          CHECK (status <> 'MISMATCHED' OR
            ("observedMapping" IS NOT NULL AND "observedMapping" <> "expectedMapping"
             AND differences IS NOT NULL AND differences <> '[]'::jsonb))
        )`,
        { transaction },
      );
      await queryInterface.addIndex('TenantPartnerLocationVerifications', ['locationId'], {
        transaction,
      });
    });
  },

  down: async (queryInterface: QueryInterface) => {
    await queryInterface.dropTable('TenantPartnerLocationVerifications');
  },
};
