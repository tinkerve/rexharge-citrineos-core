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

// A recorded start settles every attempt by the same driver on that connector:
// a charger runs one session per connector. The start time comes from the charger
// clock, which can run behind the server, so allow for one minute of difference.
// Replayed offline starts and unrelated local starts cannot release a hold.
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
    `DELETE FROM "StationCommandHolds" WHERE "tenantId"=$1 AND "stationId"=$2
      AND "requestedAt"<=$3::timestamptz+interval '1 minute'
      AND action=$4 AND ${
        ocpp16
          ? `("physicalConnectorId" IS NULL OR "physicalConnectorId"=$5)
        AND "tokenFingerprint"=encode(sha256(convert_to(id || $6::text,'UTF8')),'hex')`
          : '"remoteStartId"=$5'
      }`,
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
