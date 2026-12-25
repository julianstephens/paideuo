import {
  Button,
  Link,
  Popover,
  Portal,
  Stack,
  Tooltip,
} from "@chakra-ui/react";
import { useLayoutEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";

import { signOut } from "../lib/api/pocketbase";
import { AppIcon, Wordmark } from "./AppIcon";
import { ColorModeControl } from "./ColorModeControl";

const primaryNavigation = [
  { to: "/", label: "Overview", icon: "overview", mobileVisible: true },
  { to: "/schedule", label: "Schedule", icon: "calendar", mobileVisible: true },
  { to: "/programs", label: "Programs", icon: "programs", mobileVisible: true },
  {
    to: "/analysis",
    label: "Analysis",
    icon: "analysis",
    mobileVisible: false,
  },
  {
    to: "/annual-plan",
    label: "Annual Plan",
    icon: "plan",
    mobileVisible: true,
  },
  {
    to: "/nutrition/dashboard",
    label: "Nutrition",
    icon: "nutrition",
    mobileVisible: false,
  },
  { to: "/library", label: "Library", icon: "library", mobileVisible: true },
] as const;

const utilityNavigation = [
  { to: "/imports", label: "Imports", icon: "imports" },
  { to: "/measurements", label: "Measurements", icon: "conditioning" },
] as const;

const sidebarKey = "paideuo-sidebar-collapsed";

const readSidebarPreference = () => {
  try {
    return localStorage.getItem(sidebarKey) === "true";
  } catch {
    return false;
  }
};

const NavigationLink = ({
  to,
  label,
  icon,
  collapsed,
  mobileOverflow,
}: {
  to: string;
  label: string;
  icon: string;
  collapsed: boolean;
  mobileOverflow?: boolean;
}) => {
  const { pathname } = useLocation();
  const nutritionActive =
    icon === "nutrition" &&
    (pathname === "/nutrition" || pathname.startsWith("/nutrition/"));
  const className = ["app-nav-link", mobileOverflow ? "app-nav-overflow" : ""]
    .filter(Boolean)
    .join(" ");
  const link = (
    <NavLink
      className={className}
      to={to}
      end={to === "/"}
      aria-label={label}
      data-current={nutritionActive || undefined}
    >
      <AppIcon name={icon as Parameters<typeof AppIcon>[0]["name"]} />
      <span className="app-nav-label">{label}</span>
    </NavLink>
  );

  return collapsed ? (
    <Tooltip.Root positioning={{ placement: "right" }} openDelay={200}>
      <Tooltip.Trigger asChild>{link}</Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content hideBelow="lg">{label}</Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  ) : (
    link
  );
};

export const AppLayout = () => {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(readSidebarPreference);

  const toggleSidebar = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(sidebarKey, String(next));
    } catch {
      // The preference still applies for this visit.
    }
  };

  useLayoutEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div
      className="app-shell"
      data-sidebar-collapsed={collapsed || undefined}
      data-program-detail={/^\/programs\/[^/]+/.test(pathname) || undefined}
    >
      <Link
        href="#main-content"
        position="absolute"
        zIndex="skipLink"
        insetInlineStart="3"
        top="3"
        bg="bg.panel"
        p="3"
        borderRadius="md"
        clipPath="inset(50%)"
        _focusVisible={{ clipPath: "none" }}
      >
        Skip to main content
      </Link>
      <header className="app-header">
        <NavLink to="/" className="app-home">
          <Wordmark />
        </NavLink>
        <Popover.Root positioning={{ placement: "bottom-end" }}>
          <Popover.Trigger asChild>
            <Button variant="outline" size="sm" aria-label="Account">
              <AppIcon name="account" size={17} />
              <span className="app-account-label">Account</span>
            </Button>
          </Popover.Trigger>
          <Portal>
            <Popover.Positioner>
              <Popover.Content w="14rem" aria-label="Account settings">
                <Popover.Body>
                  <Stack gap="3">
                    <ColorModeControl />
                    <Popover.CloseTrigger asChild>
                      <Button asChild variant="outline">
                        <NavLink to="/settings">Settings</NavLink>
                      </Button>
                    </Popover.CloseTrigger>
                    <Button variant="outline" onClick={signOut}>
                      Sign out
                    </Button>
                  </Stack>
                </Popover.Body>
              </Popover.Content>
            </Popover.Positioner>
          </Portal>
        </Popover.Root>
      </header>
      <nav id="primary-navigation" aria-label="Primary" className="app-nav">
        <button
          type="button"
          className="app-nav-link app-sidebar-toggle"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          aria-controls="primary-navigation"
          title={collapsed ? "Expand sidebar" : undefined}
          onClick={toggleSidebar}
        >
          <AppIcon name={collapsed ? "expandSidebar" : "collapseSidebar"} />
          <span className="app-nav-label">Collapse sidebar</span>
        </button>
        {primaryNavigation.map((item) => (
          <NavigationLink
            key={item.to}
            {...item}
            collapsed={collapsed}
            mobileOverflow={!item.mobileVisible}
          />
        ))}
        <div className="app-nav-secondary">
          {utilityNavigation.map((item) => (
            <NavigationLink key={item.to} {...item} collapsed={collapsed} />
          ))}
        </div>
        <Popover.Root
          positioning={{ placement: "top-end" }}
          closeOnInteractOutside
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className="app-nav-link app-nav-more"
              data-current={
                [
                  ...primaryNavigation.filter((i) => !i.mobileVisible),
                  ...utilityNavigation,
                ].some(
                  ({ to }) => pathname === to || pathname.startsWith(to + "/"),
                ) || undefined
              }
            >
              <AppIcon name="more" />
              <span>More</span>
            </button>
          </Popover.Trigger>
          <Portal>
            <Popover.Positioner>
              <Popover.Content w="11rem" aria-label="More navigation">
                <Popover.Body>
                  <Stack gap="1">
                    {[
                      ...primaryNavigation.filter((i) => !i.mobileVisible),
                      ...utilityNavigation,
                    ].map((item) => (
                      <Popover.CloseTrigger key={item.to} asChild>
                        <NavLink className="app-nav-link" to={item.to}>
                          <AppIcon
                            name={
                              item.icon as Parameters<typeof AppIcon>[0]["name"]
                            }
                          />
                          {item.label}
                        </NavLink>
                      </Popover.CloseTrigger>
                    ))}
                  </Stack>
                </Popover.Body>
              </Popover.Content>
            </Popover.Positioner>
          </Portal>
        </Popover.Root>
      </nav>
      <main ref={main} id="main-content" tabIndex={-1} className="app-content">
        <div className="app-page">
          <Outlet />
        </div>
      </main>
    </div>
  );
};
