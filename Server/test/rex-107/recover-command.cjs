// SPDX-License-Identifier: Apache-2.0
// Use an operator-supplied Sequelize connection. Never infer the target DB.
// Only an independently confirmed terminal command may be released.
module.exports = async function recoverCommand(db, tenantId, stationId, confirmation) {
  return db.transaction({ isolationLevel: 'READ COMMITTED' }, async (transaction) => {
    const options = { transaction, bind: [tenantId, stationId] };
    await db.query('SELECT pg_advisory_xact_lock($1,hashtext($2))', options);
    const [rows] = await db.query(
      `SELECT h.id, h.action, h."requestedAt"::text AS "requestedAt",
              s."activeSession", s."finalizingSession"
       FROM "StationCommandHolds" h JOIN "StationTopologySnapshots" s USING ("tenantId","stationId")
       WHERE h."tenantId"=$1 AND h."stationId"=$2 ORDER BY h."requestedAt" FOR UPDATE OF h`,
      options,
    );
    if (confirmation === undefined) return rows;
    const candidate = rows.find(
      (row) => row.id === confirmation.id && row.requestedAt === confirmation.requestedAt,
    );
    if (
      !candidate ||
      candidate.activeSession !== false ||
      candidate.finalizingSession !== false ||
      confirmation.terminal !== true
    )
      throw Error('Missing terminal evidence, stale selection or busy station');
    const [removed] = await db.query(
      `DELETE FROM "StationCommandHolds" WHERE "tenantId"=$1 AND "stationId"=$2
       AND id=$3 AND "requestedAt"=$4 RETURNING id`,
      { transaction, bind: [tenantId, stationId, candidate.id, candidate.requestedAt] },
    );
    if (removed.length !== 1) throw Error('Command changed during recovery');
    return removed;
  });
};
