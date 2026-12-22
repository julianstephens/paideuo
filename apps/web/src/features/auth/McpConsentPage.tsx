import { Button, Container, HStack, Text } from "@chakra-ui/react";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import { useLocation } from "react-router";
import { Notice, PageHeader, Panel } from "../../components/ui";
import { pocketbase } from "../../lib/api/pocketbase";

export const McpConsentPage = () => {
  const { search } = useLocation();
  const scopes = new URLSearchParams(search).get("scope")?.split(/\s+/) ?? [];
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState("");

  const respond = async (approved: boolean) => {
    setPending(approved ? "allow" : "deny");
    setError("");
    try {
      const { redirect } = await pocketbase.send<{ redirect: string }>(
        "/api/paideuo/v1/mcp-oauth/consent",
        {
          method: "POST",
          body: { ...Object.fromEntries(new URLSearchParams(search)), approved },
        },
      );
      window.location.replace(redirect);
    } catch (error) {
      const description =
        error instanceof ClientResponseError ? error.response?.error_description : undefined;
      setError(
        typeof description === "string"
          ? description
          : "Unable to connect. Restart setup in ChatGPT and try again.",
      );
      setPending(null);
    }
  };

  return (
    <Container as="main" maxW="md" py="12">
      <Panel align="start">
        <PageHeader title="Connect ChatGPT to Paideuo" />
        <Text>
          ChatGPT can read your training programs and metrics, create program drafts, import
          training data, log workouts, and submit check-ins.
        </Text>
        {scopes.includes("programs:read") && (
          <Text>
            ChatGPT can read your exercise library and exercise history, and preview exercise
            conversions.
          </Text>
        )}
        {scopes.includes("programs:write") && (
          <Text>
            ChatGPT can create or update exercise definitions and link existing training components
            to exercises.
          </Text>
        )}
        {scopes.includes("workouts:read") && (
          <Text>
            ChatGPT can read published workout prescriptions and check execution availability.
          </Text>
        )}
        {scopes.includes("workouts:write") && (
          <Text>
            ChatGPT can submit completed published workout results and their execution evidence.
          </Text>
        )}
        {scopes.includes("heart-rate:read") && (
          <Text>
            ChatGPT can read your saved workout heart-rate recordings, including raw samples.
          </Text>
        )}
        {scopes.includes("nutrition:read") && (
          <Text>
            ChatGPT can read your food bank, recipes, nutrition targets, meal plans, food logs, and
            nutrition totals.
          </Text>
        )}
        {scopes.includes("nutrition:write") && (
          <Text>
            ChatGPT can manage food bank entries, categories, recipes, targets, meal plans, and food
            logs.
          </Text>
        )}
        {scopes.includes("nutrition:estimate") && (
          <Text>
            ChatGPT can request serving macro estimates using your saved OpenAI key, which may incur
            charges.
          </Text>
        )}
        {error && <Notice role="alert">{error}</Notice>}
        <HStack gap="3">
          <Button
            loading={pending === "allow"}
            disabled={pending !== null}
            onClick={() => void respond(true)}
          >
            Allow access
          </Button>
          <Button
            variant="outline"
            loading={pending === "deny"}
            disabled={pending !== null}
            onClick={() => void respond(false)}
          >
            Deny
          </Button>
        </HStack>
      </Panel>
    </Container>
  );
};
