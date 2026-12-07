import { NativeSelect } from "@chakra-ui/react";
import { FormField } from "../../components/ui";

export const mealLabels = ["Breakfast", "Lunch", "Dinner", "Snack"];

export const mealLabel = (meal?: string | null) => meal?.trim() || null;
export const mealName = (meal: string | null) => meal ?? "Unassigned";
export const mealValue = (meal: string | null) => JSON.stringify(meal);

const mealRank = (meal: string | null) => {
  if (meal === null) return mealLabels.length + 1;
  const index = mealLabels.indexOf(meal);
  return index === -1 ? mealLabels.length : index;
};

export const compareMeals = (left: string | null, right: string | null) =>
  mealRank(left) - mealRank(right) || mealName(left).localeCompare(mealName(right));

export const MealSelect = ({
  meals,
  value,
  onChange,
}: {
  meals: (string | null)[];
  value: string;
  onChange: (meal: string) => void;
}) => (
  <FormField>
    Meal
    <NativeSelect.Root maxW="xs">
      <NativeSelect.Field value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">All meals</option>
        {[...new Set(meals)].sort(compareMeals).map((meal) => (
          <option key={mealValue(meal)} value={mealValue(meal)}>
            {mealName(meal)}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  </FormField>
);
