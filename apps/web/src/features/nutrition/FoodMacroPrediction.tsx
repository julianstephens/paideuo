import { Button, Flex, Heading, IconButton, Stack, Text } from "@chakra-ui/react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useOpenAIStatus } from "../settings/openai";
import { foodsApi, macroFields } from "./foods";
import type { FoodPredictionInput, MacroEstimate } from "./foods";

const predictionFields = {
  title: "Title",
  category: "Category",
  servingDescription: "Serving description",
  size: "Serving size",
  unit: "Serving unit",
};
const requiredPredictionFields = Object.keys(predictionFields) as (keyof typeof predictionFields)[];

const readPredictionInput = (
  form: HTMLFormElement,
  oneOff: boolean,
): { input: FoodPredictionInput } | { hint: string } => {
  const fields = new FormData(form);
  const value = (name: string) => String(fields.get(name) ?? "").trim();
  const category = oneOff ? "Uncategorized" : value("category");
  const missing = requiredPredictionFields.filter(
    (name) => !(name === "category" ? category : value(name)),
  );
  if (missing.length) {
    return {
      hint:
        "Required for prediction: " +
        missing.map((name) => predictionFields[name]).join(", ") +
        ".",
    };
  }
  const servingSize = Number(value("size"));
  if (!(servingSize > 0 && servingSize <= 1000) || Number(servingSize.toFixed(3)) !== servingSize) {
    return {
      hint: "For prediction, enter a serving size greater than 0 and up to 1000, with at most three decimal places.",
    };
  }
  return {
    input: {
      title: value("title"),
      category,
      servingDescription: value("servingDescription"),
      servingSize,
      servingUnit: value("unit"),
      description: oneOff ? undefined : value("description") || undefined,
    },
  };
};

export const FoodMacroPrediction = ({
  formRef,
  ownerId,
  pending,
  foodId,
  oneOff = false,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  ownerId: string;
  pending: boolean;
  foodId?: string;
  oneOff?: boolean;
}) => {
  const status = useOpenAIStatus(ownerId);
  const request = useRef<AbortController | null>(null);
  const hintId = useId();
  const [inputHint, setInputHint] = useState("Checking food fields…");
  const [predicting, setPredicting] = useState(false);
  const [estimate, setEstimate] = useState<MacroEstimate>();
  const [predictionError, setPredictionError] = useState("");

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;

    const updateHint = () => {
      const result = readPredictionInput(form, oneOff);
      setInputHint("hint" in result ? result.hint : "");
    };
    const predictionChanged = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const field = event.target.getAttribute("name");
      if (field !== "description" && !requiredPredictionFields.some((name) => name === field))
        return;
      request.current?.abort();
      request.current = null;
      setPredicting(false);
      setEstimate(undefined);
      setPredictionError("");
      updateHint();
    };

    updateHint();
    form.addEventListener("input", predictionChanged);
    return () => {
      form.removeEventListener("input", predictionChanged);
      request.current?.abort();
      request.current = null;
    };
  }, [formRef, oneOff]);

  const predict = async () => {
    if (
      !formRef.current ||
      request.current ||
      pending ||
      !status.data?.available ||
      !status.data.configured
    )
      return;
    const result = readPredictionInput(formRef.current, oneOff);
    if ("hint" in result) {
      setInputHint(result.hint);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPredicting(true);
    setEstimate(undefined);
    setPredictionError("");
    try {
      const input = foodId ? { ...result.input, foodId } : result.input;
      const { macros } = await foodsApi.predictMacros(input, controller.signal);
      if (!controller.signal.aborted) setEstimate(macros);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setPredictionError(errorMessage(cause, "Unable to predict macros. Try again."));
      }
    } finally {
      if (request.current === controller && !controller.signal.aborted) {
        request.current = null;
        setPredicting(false);
      }
    }
  };

  const applyEstimate = () => {
    if (!estimate || pending) return;
    for (const { key } of macroFields) {
      const input = formRef.current?.elements.namedItem(oneOff ? "food-" + key : key);
      if (input instanceof HTMLInputElement) input.value = String(estimate[key]);
    }
    setEstimate(undefined);
  };

  let predictionHint = "";
  if (status.isPending) predictionHint = "Checking OpenAI settings…";
  else if (status.isError) predictionHint = "Unable to check OpenAI settings.";
  else if (!status.data?.available) predictionHint = "OpenAI is unavailable on this server.";
  else if (!status.data.configured)
    predictionHint = "Add an OpenAI API key in Settings to predict macros.";
  else predictionHint = inputHint;

  return (
    <Stack gap="2">
      <Flex align="center" gap="2">
        <Heading size="sm">Macros per serving</Heading>
        <IconButton
          type="button"
          aria-label="Predict macros"
          aria-describedby={predictionHint ? hintId : undefined}
          title="Predict macros"
          size="sm"
          variant="ghost"
          loading={predicting}
          disabled={pending || predicting || Boolean(predictionHint)}
          onClick={() => void predict()}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="m12 2 2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2Z" />
          </svg>
        </IconButton>
      </Flex>
      {predictionHint && (
        <Text id={hintId} fontSize="sm" color="fg.muted">
          {predictionHint}
        </Text>
      )}
      {predicting && (
        <Text role="status" fontSize="sm">
          Predicting macros…
        </Text>
      )}
      {predictionError && <Notice role="alert">{predictionError}</Notice>}
      {estimate && (
        <Stack gap="2">
          <Text role="status" fontSize="sm">
            OpenAI estimate per serving
          </Text>
          <Flex gap="3" wrap="wrap">
            {macroFields.map(({ key, label, unit }) => (
              <Text key={key} fontSize="sm">
                {label} {estimate[key]} {unit}
              </Text>
            ))}
          </Flex>
          <Flex gap="2">
            <Button type="button" size="sm" disabled={pending} onClick={applyEstimate}>
              Apply estimate
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEstimate(undefined)}>
              Dismiss
            </Button>
          </Flex>
        </Stack>
      )}
    </Stack>
  );
};
