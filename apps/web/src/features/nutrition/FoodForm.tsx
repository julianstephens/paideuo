import {
  Button,
  Flex,
  Heading,
  Input,
  NativeSelect,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { type FormEvent, useId, useRef } from "react";
import { FieldHelp } from "../../components/FieldHelp";
import { FormField, Notice, Panel } from "../../components/ui";
import { FoodMacroPrediction } from "./FoodMacroPrediction";
import { macroFields } from "./foods";
import type { Food, FoodChange } from "./foods";

const foodFieldHelp = {
  title: ["Title", "The name shown in your food bank and when you plan or log this food."],
  category: [
    "Category",
    "Group foods for filtering in the food bank. Manage the choices in Settings under Food categories.",
  ],
  servingDescription: [
    "Serving description",
    "A short label for one serving, such as “one small bowl” or “two slices”.",
  ],
  size: [
    "Serving size",
    "The amount in one serving. For example, enter 150 here and g as the serving unit for a 150 g serving.",
  ],
  unit: ["Serving unit", "The unit for the serving size, such as g, mL, cup, or slice."],
  description: [
    "Description",
    "Optional details such as ingredients, brand, or preparation can improve macro estimates.",
  ],
} as const;

type HelpField = keyof typeof foodFieldHelp;

const FoodFieldLabel = ({ field, id }: { field: HelpField; id: string }) => {
  const [label, description] = foodFieldHelp[field];
  return (
    <Flex align="center" gap="1">
      <label htmlFor={id}>{label}</label>
      <FieldHelp label={label} description={description} id={id + "-help"} />
    </Flex>
  );
};

type Editor = { action: "create"; title?: string } | { action: "update" | "duplicate"; food: Food };

export const FoodForm = ({
  ownerId,
  editor,
  categories,
  pending,
  error,
  close,
  save,
}: {
  ownerId: string;
  editor: Editor;
  categories: string[];
  pending: boolean;
  error: string | undefined;
  close: () => void;
  save: (change: FoodChange) => void;
}) => {
  const prefix = useId();
  const control = (field: HelpField) => ({
    id: prefix + "-" + field,
    "aria-describedby": prefix + "-" + field + "-help",
  });
  const data = editor.action === "create" ? undefined : editor.food.data;
  const duplicate = editor.action === "duplicate";
  const title =
    editor.action === "create"
      ? editor.title
      : duplicate
        ? editor.food.data.title.slice(0, 195) + " copy"
        : editor.food.data.title;
  const formRef = useRef<HTMLFormElement>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    if (editor.action === "duplicate") {
      save({ action: "duplicate", id: editor.food.id, title: value("title") });
      return;
    }
    const fields = {
      title: value("title"),
      description: value("description"),
      category: value("category"),
      notes: value("notes"),
      serving: {
        description: value("servingDescription"),
        size: Number(value("size")),
        unit: value("unit"),
      },
      macros: Object.fromEntries(
        macroFields
          .filter(({ key }) => value(key) !== "")
          .map(({ key }) => [key, Number(value(key))]),
      ),
    };
    save(
      editor.action === "create"
        ? { action: "create", data: fields }
        : { action: "update", id: editor.food.id, data: fields },
    );
  };

  return (
    <Panel>
      <Heading size="lg">{duplicate ? "Duplicate food" : data ? "Edit food" : "Add food"}</Heading>
      <form ref={formRef} onSubmit={submit}>
        <Stack gap="4">
          <FormField as="div">
            <FoodFieldLabel field="title" id={control("title").id} />
            <Input
              autoFocus
              {...control("title")}
              name="title"
              maxLength={200}
              required
              defaultValue={title}
              disabled={pending}
            />
          </FormField>
          {!duplicate && (
            <>
              <SimpleGrid columns={{ base: 1, md: 2 }} gap="4">
                <FormField as="div">
                  <FoodFieldLabel field="category" id={control("category").id} />
                  <NativeSelect.Root disabled={pending}>
                    <NativeSelect.Field
                      {...control("category")}
                      name="category"
                      defaultValue={data?.category ?? ""}
                    >
                      <option value="">No category</option>
                      {data?.category && !categories.includes(data.category) && (
                        <option value={data.category}>{data.category} (previously assigned)</option>
                      )}
                      {categories.map((category) => (
                        <option key={category} value={category}>
                          {category}
                        </option>
                      ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </FormField>
                <FormField as="div">
                  <FoodFieldLabel
                    field="servingDescription"
                    id={control("servingDescription").id}
                  />
                  <Input
                    {...control("servingDescription")}
                    name="servingDescription"
                    maxLength={200}
                    required
                    defaultValue={data?.serving.description}
                    disabled={pending}
                  />
                </FormField>
                <FormField as="div">
                  <FoodFieldLabel field="size" id={control("size").id} />
                  <Input
                    {...control("size")}
                    name="size"
                    type="number"
                    min={0}
                    max={1000}
                    step="0.001"
                    required
                    defaultValue={data?.serving.size}
                    disabled={pending}
                  />
                </FormField>
                <FormField as="div">
                  <FoodFieldLabel field="unit" id={control("unit").id} />
                  <Input
                    {...control("unit")}
                    name="unit"
                    maxLength={100}
                    required
                    defaultValue={data?.serving.unit}
                    disabled={pending}
                  />
                </FormField>
              </SimpleGrid>
              <FormField as="div">
                <FoodFieldLabel field="description" id={control("description").id} />
                <Textarea
                  {...control("description")}
                  name="description"
                  maxLength={4000}
                  defaultValue={data?.description}
                  disabled={pending}
                />
              </FormField>
              <FoodMacroPrediction
                formRef={formRef}
                ownerId={ownerId}
                pending={pending}
                foodId={editor.action === "update" ? editor.food.id : undefined}
              />
              <SimpleGrid columns={{ base: 2, md: 4 }} gap="4">
                {macroFields.map(({ key, label, unit }) => (
                  <FormField key={key} gridRow="span 2" gridTemplateRows="subgrid" minW="0">
                    <Text as="span" overflowWrap="anywhere">
                      {label} ({unit})
                    </Text>
                    <Input
                      name={key}
                      type="number"
                      min={0}
                      max={1000000}
                      step="0.001"
                      defaultValue={data?.macros[key]}
                      disabled={pending}
                    />
                  </FormField>
                ))}
              </SimpleGrid>
              <FormField>
                Notes
                <Textarea
                  name="notes"
                  maxLength={4000}
                  defaultValue={data?.notes}
                  disabled={pending}
                />
              </FormField>
            </>
          )}
          {error && <Notice role="alert">{error}</Notice>}
          <Flex gap="2">
            <Button type="submit" loading={pending}>
              {duplicate ? "Duplicate food" : "Save food"}
            </Button>
            <Button variant="outline" disabled={pending} onClick={close}>
              Cancel
            </Button>
          </Flex>
        </Stack>
      </form>
    </Panel>
  );
};
