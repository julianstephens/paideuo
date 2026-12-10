import { Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router";
import { PageHeader, Panel } from "../../components/ui";

const quickLinks = [
  { to: "/annual-plan", label: "Annual Plan", description: "Review and manage your season structure" },
  { to: "/programs", label: "Programs", description: "Browse and edit training programs" },
  { to: "/schedule", label: "Schedule", description: "Day-by-day workout calendar" },
  { to: "/library", label: "Library", description: "Exercise templates and movements" },
  { to: "/analysis", label: "Analysis", description: "Compliance and performance metrics" },
  { to: "/nutrition/dashboard", label: "Nutrition", description: "Dietary targets and food log" },
] as const;

export const OverviewPage = () => (
  <Stack gap="6">
    <PageHeader title="Overview" />
    <Grid
      templateColumns={{ base: "1fr", sm: "repeat(2, 1fr)", lg: "repeat(3, 1fr)" }}
      gap="4"
    >
      {quickLinks.map(({ to, label, description }) => (
        <Panel key={to} gap="2" asChild>
          <Link asChild _hover={{ textDecoration: "none", borderColor: "teal.border" }}>
            <RouterLink to={to}>
              <Heading as="h2" size="md" fontWeight="semibold">
                {label}
              </Heading>
              <Text color="fg.muted" fontSize="sm">
                {description}
              </Text>
            </RouterLink>
          </Link>
        </Panel>
      ))}
    </Grid>
  </Stack>
);
