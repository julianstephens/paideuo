import { useQuery } from "@tanstack/react-query";

import type { components } from "../../../../../packages/contracts/generated/api";
import { apiRequest } from "../../lib/api/request";
import { addDays, dateKey, parseDate } from "../calendar/dates";

type Schemas = components["schemas"];
export type RecoverySyncStatus = Schemas["GoogleHealthRecoveryStatus"];
export type RecoveryCategory = keyof RecoverySyncStatus["categories"];
export type GoogleHealthDay = Schemas["GoogleHealthRecoveryDay"];
export type GoogleHealthReading = Schemas["GoogleHealthRecoveryReading"];
export type GoogleHealthWeightSource = Schemas["GoogleHealthWeightSource"];

export const endpoint = "/api/paideuo/v1/google-health/recovery";
export const googleHealthRecoveryKey = (ownerId: string) => ["google-health-recovery", ownerId];
export const categoryLabels: Record<RecoveryCategory, string> = {
  sleep: "Sleep",
  restingHeartRate: "Resting heart rate",
  hrv: "Heart rate variability",
  weightImport: "Import weight",
  weightExport: "Export weight",
};
export const syncLabels: Record<string, string> = {
  paused: "Off",
  pending: "Waiting to sync",
  success: "Synced",
  partial: "Some readings were incomplete",
  no_reading: "No reading",
  permission_denied: "Permission required",
  reconnect_required: "Reconnect Google Health",
  request_failed: "Sync failed",
  incomplete: "Sync incomplete",
  rate_limited: "Waiting to retry",
  confirming_create: "Confirming export with Google Health",
  needs_review: "Google Health could not confirm the export",
  provider_rejected: "Google Health rejected the weight",
  invalid_weight: "Weight is outside the Google Health range",
  remote_missing: "The exported weight was removed in Google Health",
};

export const useGoogleHealthRecovery = (ownerId: string, start?: string, end?: string) =>
  useQuery({
    queryKey: [...googleHealthRecoveryKey(ownerId), start, end],
    queryFn: async ({ signal }): Promise<Schemas["GoogleHealthRecoveryRange"]> => {
      if (!start || !end) throw new Error("Choose a Google Health date range.");
      const chunks = [];
      let first = start;
      do {
        const last = dateKey(addDays(parseDate(first)!, 55));
        chunks.push(
          await apiRequest<Schemas["GoogleHealthRecoveryRange"]>(
            endpoint + "?" + new URLSearchParams({ start: first, end: last < end ? last : end }),
            "GET",
            undefined,
            signal,
          ),
        );
        first = dateKey(addDays(parseDate(last)!, 1));
      } while (first <= end);
      const days: Record<string, GoogleHealthDay> = {};
      for (const chunk of chunks) Object.assign(days, chunk.days);
      return { ...chunks[0]!, days };
    },
    enabled: !!start && !!end,
    retry: false,
  });

export const sourceLabel = ({ source }: Pick<GoogleHealthReading, "source">) =>
  ["Google Health", source.device || source.app || source.platform].filter(Boolean).join(" · ");

export const readingTime = ({
  measuredAt,
  offsetSeconds,
  timezone,
}: Pick<GoogleHealthReading, "measuredAt" | "offsetSeconds" | "timezone">) => {
  if (!measuredAt) return "";
  const instant = new Date(measuredAt);
  if (offsetSeconds != null) instant.setTime(instant.getTime() + offsetSeconds * 1000);
  return instant.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    timeZone: offsetSeconds == null ? (timezone ?? "UTC") : "UTC",
  });
};
