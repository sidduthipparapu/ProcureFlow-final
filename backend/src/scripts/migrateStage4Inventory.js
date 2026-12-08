import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import InventoryLot from '../models/InventoryLot.js';
import StockMovement from '../models/StockMovement.js';
import { toMilliUnits } from '../utils/retailProcurementRules.js';

const LEGACY_GRN_INDEX_NAME = 'organizationId_1_sourceGrnId_1_sourceLineKey_1';

function sameIndexKeys(existingKey = {}, expectedKey = {}) {
  return JSON.stringify(existingKey) === JSON.stringify(expectedKey);
}

/**
 * Idempotent Stage 4 database migration:
 * 1. Verifies zero duplicate GRN source keys before touching indexes.
 * 2. Backfills fixed-point milli-unit and source metadata fields preserving every Stage 3 record.
 * 3. Replaces only the legacy non-partial InventoryLot GRN index when present without partialFilterExpression.
 * 4. Builds required Stage 4 indexes without dropping unrelated indexes.
 */
export async function runStage4InventoryMigration({ dryRun = false, disconnect = false } = {}) {
  const lotColl = InventoryLot.collection;
  const movColl = StockMovement.collection;

  const summary = {
    dryRun,
    duplicateGrnKeys: 0,
    duplicateUniversalKeys: 0,
    lotsNeedingBackfill: 0,
    lotsBackfilled: 0,
    movementsNeedingBackfill: 0,
    movementsBackfilled: 0,
    legacyIndexPresent: false,
    legacyIndexReplaced: false,
    indexesEnsured: false,
  };

  try {
    const grnDuplicates = await lotColl.aggregate([
      { $match: { sourceGrnId: { $type: 'objectId' } } },
      { $group: { _id: { organizationId: '$organizationId', sourceGrnId: '$sourceGrnId', sourceLineKey: '$sourceLineKey' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 10 },
    ]).toArray();
    summary.duplicateGrnKeys = grnDuplicates.length;
    if (grnDuplicates.length > 0) {
      throw new Error(`Migration aborted: ${grnDuplicates.length} duplicate (organizationId, sourceGrnId, sourceLineKey) group(s) detected`);
    }

    const universalDuplicates = await lotColl.aggregate([
      {
        $project: {
          organizationId: 1,
          sourceType: { $ifNull: ['$sourceType', 'grn'] },
          sourceRefId: { $ifNull: ['$sourceRefId', '$sourceGrnId'] },
          sourceLineKey: 1,
        },
      },
      { $match: { sourceRefId: { $type: 'objectId' } } },
      { $group: { _id: { organizationId: '$organizationId', sourceType: '$sourceType', sourceRefId: '$sourceRefId', sourceLineKey: '$sourceLineKey' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 10 },
    ]).toArray();
    summary.duplicateUniversalKeys = universalDuplicates.length;
    if (universalDuplicates.length > 0) {
      throw new Error(`Migration aborted: ${universalDuplicates.length} duplicate universal source key group(s) detected`);
    }

    const lotFilter = {
      $or: [
        { initialQtyMilli: { $exists: false } },
        { initialQtyMilli: null },
        { quantityOnHandMilli: { $exists: false } },
        { quantityOnHandMilli: null },
        { sourceType: { $exists: false } },
        { fenceEpoch: { $exists: false } },
        { sourceRefId: null, sourceGrnId: { $type: 'objectId' } },
        { sourceRefId: { $exists: false }, sourceGrnId: { $type: 'objectId' } },
      ],
    };
    const pendingLots = await lotColl.find(lotFilter).toArray();
    summary.lotsNeedingBackfill = pendingLots.length;

    if (!dryRun && pendingLots.length > 0) {
      const ops = pendingLots.map(doc => ({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: {
              sourceType: doc.sourceType || 'grn',
              sourceRefId: doc.sourceRefId || doc.sourceGrnId || null,
              initialQtyMilli: Number.isSafeInteger(doc.initialQtyMilli) ? doc.initialQtyMilli : toMilliUnits(doc.initialQty || 0),
              quantityOnHandMilli: Number.isSafeInteger(doc.quantityOnHandMilli) ? doc.quantityOnHandMilli : toMilliUnits(doc.quantityOnHand || 0),
              fenceEpoch: Number.isSafeInteger(doc.fenceEpoch) ? doc.fenceEpoch : 0,
              isFencePlaceholder: Boolean(doc.isFencePlaceholder),
              ...(Array.isArray(doc.appliedDeductions) ? {} : { appliedDeductions: [] }),
            },
          },
        },
      }));
      const res = await lotColl.bulkWrite(ops, { ordered: true });
      summary.lotsBackfilled = res.modifiedCount || pendingLots.length;
    }

    const movFilter = {
      $or: [
        { quantityDeltaMilli: { $exists: false } },
        { quantityDeltaMilli: null },
        { stockBucket: { $exists: false } },
      ],
    };
    const pendingMovs = await movColl.find(movFilter).toArray();
    summary.movementsNeedingBackfill = pendingMovs.length;

    if (!dryRun && pendingMovs.length > 0) {
      const movOps = pendingMovs.map(doc => ({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: {
              quantityDeltaMilli: Number.isSafeInteger(doc.quantityDeltaMilli) ? doc.quantityDeltaMilli : toMilliUnits(doc.quantityDelta || 0),
              stockBucket: doc.stockBucket || 'sellable',
            },
          },
        },
      }));
      // Direct collection updateOne is used strictly inside the one-time Stage 4 migration script to backfill missing schema fields without altering delta semantics.
      const res = await movColl.bulkWrite(movOps, { ordered: true });
      summary.movementsBackfilled = res.modifiedCount || pendingMovs.length;
    }

    const existingIndexes = await lotColl.indexes().catch(() => []);
    const legacyIdx = existingIndexes.find(
      idx => idx.name === LEGACY_GRN_INDEX_NAME &&
        sameIndexKeys(idx.key, { organizationId: 1, sourceGrnId: 1, sourceLineKey: 1 }) &&
        !idx.partialFilterExpression,
    );
    summary.legacyIndexPresent = Boolean(legacyIdx);

    if (!dryRun) {
      if (legacyIdx) {
        await lotColl.dropIndex(LEGACY_GRN_INDEX_NAME);
        summary.legacyIndexReplaced = true;
      }
      await InventoryLot.createIndexes();
      await StockMovement.createIndexes();
      summary.indexesEnsured = true;
    }

    return summary;
  } finally {
    if (disconnect && mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

const isDirectCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectCli) {
  const dryRun = process.argv.includes('--dry-run');
  try {
    await connectDB();
    const result = await runStage4InventoryMigration({ dryRun, disconnect: true });
    console.log('[Stage 4 Migration]', JSON.stringify(result));
    process.exit(0);
  } catch (err) {
    console.error('[Stage 4 Migration Failed]', err.message);
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }
}
