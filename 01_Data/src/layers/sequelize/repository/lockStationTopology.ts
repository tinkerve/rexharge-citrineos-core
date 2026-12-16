// SPDX-License-Identifier: Apache-2.0
import { Sequelize, Transaction } from 'sequelize';

// The Hasura commit guard acquires the same transaction-scoped station lock.
export async function lockStationTopology(
  db: Sequelize,
  transaction: Transaction,
  tenantId: number,
  stationId: string,
): Promise<void> {
  await db.query('SELECT pg_advisory_xact_lock($1,hashtext($2))', {
    bind: [tenantId, stationId],
    transaction,
  });
}

// Migration 0003 installs the holds and discovery tables atomically.
// Database errors must propagate. Only a missing relation means legacy mode.
export async function hasCommandHolds(db: Sequelize, transaction?: Transaction) {
  const [rows] = await db.query(
    `SELECT to_regclass('"StationCommandHolds"') IS NOT NULL AS installed`,
    { transaction },
  );
  return (rows[0] as { installed: boolean }).installed;
}

// Only retire a single unambiguous dispatch when the matching transaction is
// being recorded. Older events and unrelated local starts cannot release it.
export async function consumeRemoteStart(
  db: Sequelize,
  transaction: Transaction,
  tenantId: number,
  stationId: string,
  timestamp: string,
  match: { connectorId: number; idTag: string } | { remoteStartId: number },
): Promise<void> {
  if (!(await hasCommandHolds(db, transaction))) return;
  const ocpp16 = 'idTag' in match;
  await db.query(
    `WITH candidates AS (
    SELECT id FROM "StationCommandHolds" WHERE "tenantId"=$1 AND "stationId"=$2 AND "requestedAt"<=$3
      AND action=$4 AND ${
        ocpp16
          ? `("physicalConnectorId" IS NULL OR "physicalConnectorId"=$5)
        AND "tokenFingerprint"=encode(sha256(convert_to(id || $6::text,'UTF8')),'hex')`
          : '"remoteStartId"=$5'
      }
  ) DELETE FROM "StationCommandHolds" WHERE id=(SELECT min(id) FROM candidates HAVING count(*)=1)`,
    {
      bind: [
        tenantId,
        stationId,
        timestamp,
        ...(ocpp16
          ? ['RemoteStartTransaction', match.connectorId, match.idTag]
          : ['RequestStartTransaction', match.remoteStartId]),
      ],
      transaction,
    },
  );
}
