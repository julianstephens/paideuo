import { RequireSession, SignInPage } from "../features/auth/AuthRoutes";
import { lazy, Suspense } from "react";
import { Link, Stack } from "@chakra-ui/react";
import {
  Link as RouterLink,
  Navigate,
  Outlet,
  createBrowserRouter,
  useLocation,
  useParams,
} from "react-router";
import { RouteErrorBoundary } from "./AppErrorBoundary";
import { PageHeader, Panel } from "../components/ui";
import { AppLayout } from "./AppLayout";

const LegacyCalendar = () => {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: "/schedule", search, hash }} replace />;
};
const LegacyMetrics = () => {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: "/analysis", search, hash }} replace />;
};
const LegacyWeeklyReview = () => {
  const { programId, weekId } = useParams();
  const { search, hash } = useLocation();
  return (
    <Navigate
      to={{
        pathname: `/analysis/weekly-reviews/${encodeURIComponent(programId ?? "")}/${encodeURIComponent(weekId ?? "")}`,
        search,
        hash,
      }}
      replace
    />
  );
};
const OverviewPage = lazy(() =>
  import("../features/overview/OverviewPage").then((m) => ({ default: m.OverviewPage })),
);
const RouteLoading = () => <p role="status">Loading workspace…</p>;

const Home = () => {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  return ["date", "view", "session", "log", "program"].some((key) => params.has(key)) ? (
    <LegacyCalendar />
  ) : (
    <Suspense fallback={<RouteLoading />}>
      <OverviewPage />
    </Suspense>
  );
};

export const router = createBrowserRouter([
  {
    Component: Outlet,
    ErrorBoundary: RouteErrorBoundary,
    HydrateFallback: RouteLoading,
    children: [
      { path: "sign-in", Component: SignInPage },
      {
        Component: RequireSession,
        children: [
          {
            path: "mcp/authorize",
            lazy: () =>
              import("../features/auth/McpConsentPage").then((m) => ({
                Component: m.McpConsentPage,
              })),
          },
          {
            Component: AppLayout,
            children: [
              { index: true, Component: Home },
              {
                path: "annual-plan",
                lazy: () =>
                  import("../features/annual-plan/AnnualPlanPage").then((m) => ({
                    Component: m.AnnualPlanPage,
                  })),
              },
              {
                path: "programs/:programId?",
                lazy: () =>
                  import("../features/programs/ProgramsPage").then((m) => ({
                    Component: m.ProgramsPage,
                  })),
              },
              { path: "programs/:programId/weekly-reviews/:weekId", Component: LegacyWeeklyReview },
              {
                path: "programs/:programId/blocks/:blockId",
                lazy: () =>
                  import("../features/blocks/BlockPage").then((m) => ({ Component: m.BlockPage })),
              },
              {
                path: "schedule",
                lazy: () =>
                  import("../features/calendar/CalendarPage").then((m) => ({
                    Component: m.CalendarPage,
                  })),
              },
              { path: "calendar", Component: LegacyCalendar },
              {
                path: "library",
                lazy: () =>
                  import("../features/templates/LibraryPage").then((m) => ({
                    Component: m.LibraryPage,
                  })),
              },
              {
                path: "analysis",
                lazy: () =>
                  import("../features/compliance/MetricsPage").then((m) => ({
                    Component: m.AnalysisPage,
                  })),
              },
              {
                path: "analysis/weekly-reviews/:programId/:weekId",
                lazy: () =>
                  import("../features/reviews/WeeklyReviewPage").then((m) => ({
                    Component: m.WeeklyReviewPage,
                  })),
              },
              { path: "metrics", Component: LegacyMetrics },
              {
                path: "nutrition",
                lazy: () =>
                  import("../features/nutrition/PlannerPage").then((m) => ({
                    Component: m.PlannerPage,
                  })),
              },
              {
                path: "nutrition/planner",
                lazy: () =>
                  import("../features/nutrition/PlannerPage").then((m) => ({
                    Component: m.PlannerPage,
                  })),
              },
              {
                path: "nutrition/dashboard",
                lazy: () =>
                  import("../features/nutrition/NutritionDashboardPage").then((m) => ({
                    Component: m.NutritionDashboardPage,
                  })),
              },
              {
                path: "nutrition/foods",
                lazy: () =>
                  import("../features/nutrition/FoodBankPage").then((m) => ({
                    Component: m.FoodBankPage,
                  })),
              },
              {
                path: "nutrition/foods/:foodId/recipe",
                lazy: () =>
                  import("../features/nutrition/RecipePage").then((m) => ({
                    Component: m.FoodRecipePage,
                  })),
              },
              {
                path: "nutrition/recipes/:entryKind/:entryId",
                lazy: () =>
                  import("../features/nutrition/RecipePage").then((m) => ({
                    Component: m.EntryRecipePage,
                  })),
              },
              {
                path: "imports",
                lazy: () =>
                  import("../features/imports/ImportsPage").then((m) => ({
                    Component: m.ImportsPage,
                  })),
              },
              {
                path: "settings",
                lazy: () =>
                  import("../features/settings/SettingsPage").then((m) => ({
                    Component: m.SettingsPage,
                  })),
              },
              {
                path: "measurements",
                lazy: () =>
                  import("../features/measurements/MeasurementsPage").then((m) => ({
                    Component: m.MeasurementsPage,
                  })),
              },
              {
                path: "*",
                element: (
                  <Stack gap="5">
                    <PageHeader title="Page not found" />
                    <Panel align="start">
                      <Link asChild variant="underline">
                        <RouterLink to="/">Back to Overview</RouterLink>
                      </Link>
                    </Panel>
                  </Stack>
                ),
              },
            ],
          },
        ],
      },
    ],
  },
]);
