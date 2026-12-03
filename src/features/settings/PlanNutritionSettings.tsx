import { Button, Heading, NativeSelect } from "@chakra-ui/react";
import { FormField, Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useCheckInPreferences, useSaveCheckInPreferences } from "../recovery/checkInPreferences";

export const PlanNutritionSettings = ({ ownerId }: { ownerId: string }) => {
  const preferences = useCheckInPreferences(ownerId);
  const save = useSaveCheckInPreferences(ownerId);

  return (
    <Panel as="section">
      <Heading as="h2" size="md">
        Plan navigation
      </Heading>
      <FormField>
        Open from the Nutrition tab
        <NativeSelect.Root disabled={!preferences.data || save.isPending} maxW="xs">
          <NativeSelect.Field
            value={preferences.data?.planNutritionView ?? "dashboard"}
            onChange={(event) =>
              save.mutate({
                group: "planNutritionView",
                planNutritionView: event.target.value === "planner" ? "planner" : "dashboard",
              })
            }
          >
            <option value="dashboard">Nutrition Dashboard</option>
            <option value="planner">Meal Planner</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
      {preferences.isError && (
        <>
          <Notice role="alert">Unable to load Plan navigation settings.</Notice>
          <Button size="sm" alignSelf="start" onClick={() => void preferences.refetch()}>
            Retry
          </Button>
        </>
      )}
      {save.isError && (
        <Notice role="alert">{errorMessage(save.error, "Unable to save Plan navigation.")}</Notice>
      )}
      {save.isSuccess && <Notice role="status">Nutrition tab updated.</Notice>}
    </Panel>
  );
};
