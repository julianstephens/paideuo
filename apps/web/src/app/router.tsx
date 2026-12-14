import { McpConsentPage } from "../features/auth/McpConsentPage";
import { RequireSession, SignInPage } from "../features/auth/AuthRoutes";
import { BlockPage } from "../features/blocks/BlockPage";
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
import { AnnualPlanPage } from "../features/annual-plan/AnnualPlanPage";
import { CalendarPage } from "../features/calendar/CalendarPage";
import { AnalysisPage } from "../features/compliance/MetricsPage";
import { WeeklyReviewPage } from "../features/reviews/WeeklyReviewPage";
import { ProgramsPage } from "../features/programs/ProgramsPage";
import { FoodBankPage } from "../features/nutrition/FoodBankPage";
import { NutritionDashboardPage } from "../features/nutrition/NutritionDashboardPage";
import { PlannerPage } from "../features/nutrition/PlannerPage";
import { EntryRecipePage, FoodRecipePage } from "../features/nutrition/RecipePage";
import { LibraryPage } from "../features/templates/LibraryPage";
import { PageHeader, Panel } from "../components/ui";
import { AppLayout } from "./AppLayout";
import { ImportsPage } from "../features/imports/ImportsPage";
import { SettingsPage } from "../features/settings/SettingsPage";
import { MeasurementsPage } from "../features/measurements/MeasurementsPage";
import { OverviewPage } from "../features/overview/OverviewPage";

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
const Home = () => {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  return ["date", "view", "session", "log", "program"].some((key) => params.has(key)) ? (
    <LegacyCalendar />
  ) : (
    <OverviewPage />
  );
};

export const router = createBrowserRouter([
  {
    Component: Outlet,
    ErrorBoundary: RouteErrorBoundary,
    children: [
      { path: "sign-in", Component: SignInPage },
      {
        Component: RequireSession,
        children: [
          { path: "mcp/authorize", Component: McpConsentPage },
          {
            Component: AppLayout,
            children: [
              { index: true, Component: Home },
              { path: "annual-plan", Component: AnnualPlanPage },
              { path: "programs/:programId?", Component: ProgramsPage },
              { path: "programs/:programId/weekly-reviews/:weekId", Component: LegacyWeeklyReview },
              { path: "programs/:programId/blocks/:blockId", Component: BlockPage },
              { path: "schedule", Component: CalendarPage },
              { path: "calendar", Component: LegacyCalendar },
              { path: "library", Component: LibraryPage },
              { path: "analysis", Component: AnalysisPage },
              { path: "analysis/weekly-reviews/:programId/:weekId", Component: WeeklyReviewPage },
              { path: "metrics", Component: LegacyMetrics },
              { path: "nutrition", Component: PlannerPage },
              { path: "nutrition/planner", Component: PlannerPage },
              { path: "nutrition/dashboard", Component: NutritionDashboardPage },
              { path: "nutrition/foods", Component: FoodBankPage },
              { path: "nutrition/foods/:foodId/recipe", Component: FoodRecipePage },
              { path: "nutrition/recipes/:entryKind/:entryId", Component: EntryRecipePage },
              { path: "imports", Component: ImportsPage },
              { path: "settings", Component: SettingsPage },
              { path: "measurements", Component: MeasurementsPage },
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
