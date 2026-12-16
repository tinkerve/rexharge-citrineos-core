// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { QueryInterface } from 'sequelize';

export = {
  up: async (qi: QueryInterface) => {
    await qi.sequelize.transaction(async (transaction) => {
      await qi.sequelize.query(
        `ALTER TABLE "TenantPartnerLocationVerifications"
          ADD COLUMN operation text NOT NULL DEFAULT 'VERIFY' CHECK (operation IN ('VERIFY','RESYNC')),
          ADD COLUMN phase text NOT NULL DEFAULT 'READ' CHECK (phase IN ('READ','PUBLISH')),
          ADD COLUMN "attemptCount" integer NOT NULL DEFAULT 0 CHECK ("attemptCount" >= 0),
          ADD COLUMN "lastAttemptAt" timestamptz,
          ADD COLUMN "nextAttemptAt" timestamptz,
          ADD COLUMN "lastAttemptCode" varchar(64) CHECK ("lastAttemptCode" ~ '^[A-Z][A-Z0-9_]*$'),
          ADD COLUMN "lockedBy" uuid,
          ADD COLUMN "lockedUntil" timestamptz,
          ADD CHECK (operation = 'RESYNC' OR phase = 'READ'),
          ADD CHECK (("lockedBy" IS NULL) = ("lockedUntil" IS NULL)),
          ADD CHECK (status = 'PENDING' OR ("nextAttemptAt" IS NULL AND "lockedBy" IS NULL));
        CREATE INDEX partner_verification_due ON "TenantPartnerLocationVerifications"
          ("nextAttemptAt" NULLS FIRST, "requestedAt") WHERE status = 'PENDING'`,
        { transaction },
      );
    });
  },
  down: async (qi: QueryInterface) => {
    await qi.sequelize.query(
      `ALTER TABLE "TenantPartnerLocationVerifications"
        DROP COLUMN operation, DROP COLUMN phase, DROP COLUMN "attemptCount",
        DROP COLUMN "lastAttemptAt", DROP COLUMN "nextAttemptAt", DROP COLUMN "lastAttemptCode",
        DROP COLUMN "lockedBy", DROP COLUMN "lockedUntil"`,
    );
  },
};
