import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import Organization from '../models/Organization.js';
import Store from '../models/Store.js';
import User from '../models/User.js';
import { ensureDefaultRetailStore } from '../services/retailMasterService.js';

/**
 * Idempotent MVP Phase 1 migration:
 * - Creates "Main Store" (code: "MAIN") ONLY for retail organizations with ZERO Store documents.
 * - Never creates a second store for orgs with existing stores (e.g. STR-01 or multi-store orgs).
 * - Never reactivates inactive stores or invents a store when only inactive stores exist.
 * - Safely links un-assigned employee accounts in single-active-store orgs.
 */
export async function runMvpPhase1Migration({ dryRun = false, disconnect = false } = {}) {
  const retailOrgs = await Organization.find({ businessType: 'retail' }).lean();
  const summary = {
    dryRun,
    retailOrganizationsScanned: retailOrgs.length,
    orgsNeedingDefaultStore: 0,
    defaultStoresCreated: 0,
    orgsPreservedExistingSingleStore: 0,
    orgsPreservedMultiStore: 0,
    orgsWithInactiveOnlyStores: 0,
    staffNeedingStoreLink: 0,
    staffLinkedToSingleStore: 0,
  };

  try {
    for (const org of retailOrgs) {
      let stores = await Store.find({ organizationId: org._id }).sort('createdAt').lean();
      let activeStores = [];
      if (stores.length === 0) {
        summary.orgsNeedingDefaultStore += 1;
        if (!dryRun) {
          const res = await ensureDefaultRetailStore(org._id);
          if (res.created) summary.defaultStoresCreated += 1;
          if (res.store) activeStores = [res.store];
        } else {
          continue;
        }
      } else {
        activeStores = stores.filter(s => s.active !== false);
        if (activeStores.length === 0) {
          summary.orgsWithInactiveOnlyStores += 1;
          continue;
        }
      }

      if (activeStores.length === 1) {
        if (stores.length > 0) summary.orgsPreservedExistingSingleStore += 1;
        const singleStore = activeStores[0];
        const unlinkedStaff = await User.find({
          organizationId: org._id,
          role: 'employee',
          $or: [{ storeIds: { $exists: false } }, { storeIds: { $size: 0 } }],
        }).select('_id');

        if (unlinkedStaff.length > 0) {
          summary.staffNeedingStoreLink += unlinkedStaff.length;
          if (!dryRun) {
            const upd = await User.updateMany(
              {
                _id: { $in: unlinkedStaff.map(u => u._id) },
                organizationId: org._id,
                role: 'employee',
                $or: [{ storeIds: { $exists: false } }, { storeIds: { $size: 0 } }],
              },
              { $set: { storeIds: [singleStore._id] } },
            );
            summary.staffLinkedToSingleStore += upd.modifiedCount || unlinkedStaff.length;
          }
        }
      } else {
        summary.orgsPreservedMultiStore += 1;
      }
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
    const result = await runMvpPhase1Migration({ dryRun, disconnect: true });
    console.log('[MVP Phase 1 Migration]', JSON.stringify(result));
    process.exit(0);
  } catch (err) {
    console.error('[MVP Phase 1 Migration Failed]', err.message);
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }
}
