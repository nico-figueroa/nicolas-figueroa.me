import { getInteractionDashboardData } from "./interactions-store.mjs";
import { createGuideAdaptationStore } from "./guide-adaptation.mjs";
import { withDatabaseTransaction } from "./sql.mjs";

const ADAPTATION_MODULES = new Set(["guide", "fit"]);

export function createOwnerStore({
  transaction = withDatabaseTransaction,
  getDashboardData = getInteractionDashboardData,
  guideAdaptation = createGuideAdaptationStore(),
} = {}) {
  async function disableAdaptation(module, now = new Date()) {
    if (!ADAPTATION_MODULES.has(module)) throw new TypeError("Unsupported adaptation module.");
    if (module === "guide") return guideAdaptation.disable(now);
    return transaction(async (client) => {
      const result = await client.query(
        `SELECT new_value
           FROM behavior_change
          WHERE module = $1
            AND setting_key = 'adaptation_enabled'
          ORDER BY changed_at DESC, change_id DESC
          LIMIT 1
          FOR UPDATE`,
        [module],
      );
      if ((result.rows[0]?.new_value || "disabled") !== "enabled") return false;
      await client.query(
        `INSERT INTO behavior_change
          (module, change_kind, setting_key, previous_value, new_value, changed_at)
         VALUES ($1, 'disable', 'adaptation_enabled', 'enabled', 'disabled', $2)`,
        [module, now],
      );
      return true;
    });
  }

  async function revertLatestPromotion(module, now = new Date()) {
    if (!ADAPTATION_MODULES.has(module)) throw new TypeError("Unsupported adaptation module.");
    if (module === "guide") return guideAdaptation.revert(now);
    return transaction(async (client) => {
      const result = await client.query(
        `SELECT setting_key, previous_value, new_value, change_kind
           FROM behavior_change
          WHERE module = $1
            AND setting_key <> 'adaptation_enabled'
          ORDER BY changed_at DESC, change_id DESC
          LIMIT 1
          FOR UPDATE`,
        [module],
      );
      const promotion = result.rows[0];
      if (!promotion || promotion.change_kind !== "promote") return false;
      await client.query(
        `INSERT INTO behavior_change
          (module, change_kind, setting_key, previous_value, new_value, changed_at)
         VALUES ($1, 'revert', $2, $3, $4, $5)`,
        [
          module,
          promotion.setting_key,
          promotion.new_value,
          promotion.previous_value,
          now,
        ],
      );
      return true;
    });
  }

  return {
    enableAdaptation: (module, generation, now) => module === "guide"
      ? guideAdaptation.enable(generation, now) : Promise.resolve(false),
    disableAdaptation,
    revertLatestPromotion,
    getDashboardData: async (options) => {
      const data = await getDashboardData(options);
      if (options?.exportAll) return data;
      try {
        return { ...data, guideEvaluation: await guideAdaptation.evaluation() };
      } catch {
        return { ...data, guideEvaluation: null };
      }
    },
    approveGuideCandidate: guideAdaptation.approve,
  };
}

const ownerStore = createOwnerStore();

export const disableOwnerAdaptation = ownerStore.disableAdaptation;
export const enableOwnerAdaptation = ownerStore.enableAdaptation;
export const approveOwnerGuideCandidate = ownerStore.approveGuideCandidate;
export const revertOwnerPromotion = ownerStore.revertLatestPromotion;
export const getOwnerDashboardData = ownerStore.getDashboardData;
