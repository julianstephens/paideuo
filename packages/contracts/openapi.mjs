import * as media from "./schemas/library-media.mjs";
import * as calendar from "./schemas/calendar.mjs";
import * as healthRecording from "./schemas/health-recording.mjs";
import * as nutrition from "./schemas/nutrition.mjs";
import * as metrics from "./schemas/metrics.mjs";
import * as measurementsV1 from "./schemas/performance-measurements-v1.mjs";
import * as programInterchange from "./schemas/program-interchange.mjs";
import * as programRevisions from "./schemas/program-revisions.mjs";
import * as recovery from "./schemas/recovery.mjs";
import { integer, json, object, ref, text } from "./schemas/shared.mjs";

const errorResponse = (description) => ({ description, content: json(ref("PocketBaseError")) });

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Paideuo HTTP API",
    version: "1.0.0",
    description:
      "Existing workout execution, calendar, nutrition, recovery, performance measurement and health-recording endpoints.",
  },
  servers: [{ url: "/" }],
  security: [{ pocketBaseSession: [] }],
  tags: [
    { name: "Library media", description: "Private optional covers for reusable library items." },
    {
      name: "Calendar and execution",
      description: "Dated sessions, prescriptions and logged workouts.",
    },
    {
      name: "Metrics",
      description: "Owned training-period metrics and component execution evidence.",
    },
    { name: "Nutrition", description: "Food bank, recipes, planning, targets and consumption." },
    { name: "Recovery", description: "Daily check-ins and display preferences." },
    {
      name: "Performance measurements",
      description:
        "Versioned measurement protocols, attempts, and user-managed definitions and observations.",
    },
    {
      name: "Health recording",
      description: "Google Health workout recordings and exercise links.",
    },
    {
      name: "Program revisions",
      description: "Previewed, auditable changes to versioned program publications.",
    },
  ],
  paths: {
    ...media.paths,
    ...calendar.paths,
    ...nutrition.paths,
    ...metrics.paths,
    ...recovery.paths,
    ...measurementsV1.paths,
    ...healthRecording.paths,
    ...programRevisions.paths,
    ...programInterchange.paths,
  },
  components: {
    securitySchemes: {
      pocketBaseSession: {
        type: "apiKey",
        in: "header",
        name: "Authorization",
        description: "Raw PocketBase auth token for a paideuo_users account.",
      },
      nutritionServiceToken: {
        type: "http",
        scheme: "bearer",
        description: "Paideuo nutrition service credential with the operation’s required grant.",
      },
    },
    responses: {
      Unauthorized: errorResponse("Authentication is missing or invalid."),
      400: errorResponse("Invalid input or operation for the current state."),
      403: errorResponse("The service credential lacks the required grant."),
      404: errorResponse("The requested resource is unavailable to this owner."),
      409: errorResponse("The request conflicts with the current state."),
      413: errorResponse("The request or stored evidence exceeds the size limit."),
      503: errorResponse("Library image storage is unavailable."),
      429: errorResponse("The nutrition request budget was exceeded."),
    },
    schemas: {
      PocketBaseError: object({
        status: integer,
        message: text,
        data: { type: "object", additionalProperties: true },
      }),
      ...media.schemas,
      ...calendar.schemas,
      ...nutrition.schemas,
      ...metrics.schemas,
      ...recovery.schemas,
      ...measurementsV1.schemas,
      ...healthRecording.schemas,
      ...programRevisions.schemas,
      ...programInterchange.schemas,
    },
  },
};
