import type { NutritionTotals } from "./planned";

export const estimate = (totals: NutritionTotals, macro: keyof NutritionTotals["macros"]) => {
  const { subtotal, knownCount } = totals.macros[macro];
  return {
    subtotal,
    available: totals.entryCount > 0,
    partial: knownCount < totals.entryCount,
  };
};

export const completeAmount = ({ partial, available, subtotal }: ReturnType<typeof estimate>) =>
  available && !partial ? subtotal : null;

export const nutritionNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

export const formatAmount = (
  { subtotal, available, partial }: ReturnType<typeof estimate>,
  unit?: string,
) => {
  if (!available) return "—";
  if (subtotal === null) return "Unknown";
  const value = nutritionNumber.format(subtotal) + (unit ? ` ${unit}` : "");
  return partial ? `${value} (partial)` : value;
};
