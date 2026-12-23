import { Button, Flex, Heading, Input, Link, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ClientResponseError } from "pocketbase";
import { useSearchParams } from "react-router";
import { FormField, Notice, Panel } from "../../components/ui";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { apiRequest, errorMessage } from "../../lib/api/request";

import { GoogleHealthExerciseSync } from "./GoogleHealthExerciseSync";
import { GoogleHealthRecoverySettings } from "./GoogleHealthRecoverySettings";
import {
  googleHealthRecoveryKey,
  type RecoveryCategory,
  type RecoverySyncStatus,
} from "../recovery/googleHealthRecovery";
import { checkInKey } from "../recovery/recovery";

const endpoint = "/api/paideuo/v1/google-health";
const storageKey = (ownerId: string) => `paideuo:google-health:state:${ownerId}`;

type AutoSyncPreferences = { enabled: boolean; delayMinutes: number };
type GoogleHealthStatus = {
  available: boolean;
  connected: boolean;
  autoSync: AutoSyncPreferences;
  recovery?: RecoverySyncStatus;
};

const AutoSyncSettings = ({
  settings,
  onSave,
  pending,
  unavailable,
  error,
}: {
  settings: AutoSyncPreferences;
  onSave: (settings: AutoSyncPreferences) => void;
  pending: boolean;
  unavailable: boolean;
  error: unknown;
}) => {
  const disabled = pending || unavailable;
  const [enabled, setEnabled] = useState(settings.enabled);
  const [delay, setDelay] = useState(String(settings.delayMinutes));
  const delayMinutes = Number(delay);
  const validDelay = /^\d+$/.test(delay) && Number.isSafeInteger(delayMinutes);
  const changed = enabled !== settings.enabled || delayMinutes !== settings.delayMinutes;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (validDelay && changed && !disabled) onSave({ enabled, delayMinutes });
      }}
    >
      <Stack gap="2" align="start">
        <Flex as="label" gap="2" align="center">
          <input
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Automatically sync workout heart rate
        </Flex>
        <FormField>
          Delay after workout completion (minutes)
          <Input
            type="number"
            min={0}
            step={1}
            required
            value={delay}
            disabled={disabled}
            onChange={(event) => setDelay(event.target.value)}
          />
        </FormField>
        <Text fontSize="sm" color="fg.muted">
          Applies to newly completed workouts with saved timing. If samples are delayed, Paideuo
          retries for up to an hour after the first attempt.
        </Text>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          loading={pending}
          disabled={disabled || !validDelay || !changed}
        >
          Save auto-sync settings
        </Button>
        {Boolean(error) && (
          <Notice role="alert">{errorMessage(error, "Unable to save auto-sync settings.")}</Notice>
        )}
      </Stack>
    </form>
  );
};

export const GoogleHealthSettings = ({ ownerId }: { ownerId: string }) => {
  const [search, setSearch] = useSearchParams();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [deleteImportedData, setDeleteImportedData] = useState(false);
  const [revocationFailed, setRevocationFailed] = useState(false);
  const disconnectTrigger = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<{ message: string; needsSetup?: boolean } | null>(null);
  const handledCallback = useRef(false);
  const statusKey = ["google-health", ownerId];
  const status = useQuery({
    queryKey: statusKey,
    queryFn: ({ signal }) => apiRequest<GoogleHealthStatus>(endpoint, "GET", undefined, signal),
    retry: false,
  });
  const saveAutoSync = useMutation({
    mutationFn: (settings: AutoSyncPreferences) =>
      apiRequest<AutoSyncPreferences>(endpoint + "/auto-sync", "PATCH", settings),
    onSuccess: async (autoSync) => {
      await queryClient.cancelQueries({ queryKey: statusKey });
      queryClient.setQueryData<GoogleHealthStatus>(statusKey, (previous) =>
        previous ? { ...previous, autoSync } : undefined,
      );
      await queryClient.invalidateQueries({ queryKey: ["google-health-workout-check", ownerId] });
    },
  });
  const disconnect = useMutation({
    mutationFn: () =>
      apiRequest<{ connected: false; revoked: boolean }>(endpoint + "/disconnect", "POST", {
        deleteImportedData,
      }),
    onSuccess: async ({ revoked }) => {
      setRevocationFailed(!revoked);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: statusKey }),
        queryClient.invalidateQueries({ queryKey: googleHealthRecoveryKey(ownerId) }),
        queryClient.invalidateQueries({ queryKey: checkInKey(ownerId) }),
        queryClient.invalidateQueries({ queryKey: ["google-health-workout-check", ownerId] }),
      ]);
    },
  });

  useEffect(() => {
    const state = search.get("state");
    const code = search.get("code");
    const denied = search.has("error");
    if ((!state && !code && !denied) || handledCallback.current) return;

    handledCallback.current = true;
    const cleaned = new URLSearchParams(search);
    for (const field of [
      "state",
      "code",
      "error",
      "error_description",
      "scope",
      "authuser",
      "prompt",
      "iss",
    ]) {
      cleaned.delete(field);
    }
    setSearch(cleaned, { replace: true });

    const complete = async () => {
      setBusy(true);
      try {
        const expectedState = sessionStorage.getItem(storageKey(ownerId));
        if (!state || state !== expectedState) {
          setError({ message: "Start a new Google Health connection from this tab." });
          return;
        }
        sessionStorage.removeItem(storageKey(ownerId));
        await apiRequest(`${endpoint}/complete`, "POST", { state, code, denied });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["google-health", ownerId] }),
          queryClient.invalidateQueries({ queryKey: googleHealthRecoveryKey(ownerId) }),
        ]);
      } catch (cause) {
        setError({
          message: errorMessage(cause, "Unable to connect Google Health."),
          needsSetup:
            cause instanceof ClientResponseError &&
            cause.response.data?.reason === "ACCOUNT_NOT_LINKED",
        });
      } finally {
        setBusy(false);
      }
    };
    void complete();
  }, [ownerId, queryClient, search, setSearch]);

  const connect = async (reconnect = false, category?: RecoveryCategory, timezone?: string) => {
    setError(null);
    setBusy(true);
    try {
      const result = await apiRequest<{ state: string; authorizationUrl: string }>(
        `${endpoint}/start`,
        "POST",
        { reconnect, ...(category && { category, timezone }) },
      );
      sessionStorage.setItem(storageKey(ownerId), result.state);
      window.location.assign(result.authorizationUrl);
    } catch (cause) {
      setError({ message: errorMessage(cause, "Unable to start the Google Health connection.") });
      setBusy(false);
    }
  };

  return (
    <Panel as="section" align="start" gap="3">
      <Heading as="h2" size="md">
        Google Health
      </Heading>
      {error && (
        <Stack align="start" gap="2">
          <Notice role="alert">{error.message}</Notice>
          {error.needsSetup && (
            <Link href="https://fitbit.google.com/auth/signup" variant="underline">
              Set up Google Health
            </Link>
          )}
        </Stack>
      )}
      {status.isError && (
        <Notice role="alert">Unable to load the Google Health connection status.</Notice>
      )}
      {(status.isPending || busy) && <Notice role="status">Checking Google Health…</Notice>}
      {status.data?.connected && (
        <Text role="status">
          {status.data.available ? "Connected" : "Connected (sync unavailable)"}
        </Text>
      )}
      {status.data?.connected && !status.data.available && (
        <Notice role="alert">
          Google Health is unavailable on this server. Your saved connection is retained. Restore
          the server configuration before syncing or reconnecting.
        </Notice>
      )}
      {status.data?.connected && status.data.available && (
        <Button variant="outline" disabled={busy} onClick={() => void connect(true)}>
          Reconnect Google Health
        </Button>
      )}
      {status.data?.connected && (
        <AutoSyncSettings
          key={`${ownerId}:${status.data.autoSync.enabled}:${status.data.autoSync.delayMinutes}`}
          settings={status.data.autoSync}
          onSave={(settings) => saveAutoSync.mutate(settings)}
          pending={saveAutoSync.isPending}
          unavailable={!status.data.available}
          error={saveAutoSync.error}
        />
      )}
      {status.data?.connected && status.data.available && (
        <GoogleHealthExerciseSync endpoint={endpoint} />
      )}
      {status.data?.connected && status.data.recovery && (
        <GoogleHealthRecoverySettings
          ownerId={ownerId}
          status={status.data.recovery}
          busy={busy || disconnect.isPending || !status.data.available}
          onAuthorize={(category, timezone) => void connect(true, category, timezone)}
        />
      )}
      {status.data?.connected && !status.data.recovery && (
        <Notice role="alert">
          Recovery and weight settings were not returned by the server. Check that the backend and
          web release are compatible.
        </Notice>
      )}
      {status.data?.connected && (
        <Button
          ref={disconnectTrigger}
          size="sm"
          variant="outline"
          disabled={busy || disconnect.isPending}
          onClick={() => {
            setDeleteImportedData(false);
            setDisconnectOpen(true);
          }}
        >
          Disconnect Google Health
        </Button>
      )}
      {disconnectOpen && (
        <ConfirmationDialog
          title="Disconnect Google Health?"
          description="Disconnecting stops Google Health imports and exports. Choose whether to keep the data already imported into Paideuo."
          confirmLabel={
            deleteImportedData
              ? "Disconnect and delete imported data"
              : "Disconnect and keep imported data"
          }
          destructive={deleteImportedData}
          returnFocus={() => disconnectTrigger.current}
          onDismiss={() => setDisconnectOpen(false)}
          onConfirm={() => disconnect.mutate()}
        >
          <Flex as="label" align="center" gap="2">
            <input
              type="checkbox"
              checked={deleteImportedData}
              onChange={(event) => setDeleteImportedData(event.target.checked)}
            />
            Delete imported Google Health data from Paideuo
          </Flex>
        </ConfirmationDialog>
      )}
      {disconnect.error && (
        <Notice role="alert">
          {errorMessage(disconnect.error, "Unable to disconnect Google Health.")}
        </Notice>
      )}
      {revocationFailed && (
        <Notice role="status">
          Paideuo disconnected. To revoke the Google grant, remove Paideuo from your{" "}
          <Link href="https://myaccount.google.com/connections" variant="underline">
            Google Account connections
          </Link>
          .
        </Notice>
      )}
      {status.data &&
        !status.data.connected &&
        (status.data.available ? (
          <>
            <Text fontSize="sm" color="fg.muted">
              Set up your profile in the Google Health app with the Google Account you want to
              connect.
            </Text>
            <Button colorPalette="teal" disabled={busy} onClick={() => void connect()}>
              Connect Google Health
            </Button>
          </>
        ) : (
          <Text fontSize="sm" color="fg.muted">
            Google Health is unavailable on this server.
          </Text>
        ))}
    </Panel>
  );
};
