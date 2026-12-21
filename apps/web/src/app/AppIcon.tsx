const paths = {
  brand: "M3 17 9 7h4l-6 10zm9 0 6-10h3l-6 10z",
  overview: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 22V12h6v10",
  calendar:
    "M8 3v4m8-4v4M4 10h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2 9h2m4 0h2m-8 3h2",
  plan: "M4 7h16M4 12h16M4 17h16M7 7h6m-2 5h6m-9 5h5",
  programs: "M4 8v8m16-8v8M7 5v14M17 5v14M7 12h10",
  metrics: "M4 4v16h16M8 16v-4m5 4V8m5 8V5",
  analysis: "M4 4v16h16M8 16v-4m5 4V8m5 8V5",
  library: "M4 5h4v14H4zm4 0h4v14H8zm6 1 4-1 3 13-4 1z",
  imports: "M12 15V3m-4 4 4-4 4 4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  collapseSidebar: "M4 5h16v14H4zM9 5v14m7-10-3 3 3 3",
  expandSidebar: "M4 5h16v14H4zM9 5v14m4-10 3 3-3 3",
  account: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  plus: "M12 5v14M5 12h14",
  edit: "m14 6 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13m-8 4v5m4-5v5",
  check: "M5 12l4 4L19 6",
  nutrition: "M3 13h18a8 8 0 0 1-8 7h-2a8 8 0 0 1-8-7Zm7-3 5-6m-1 6 5-6",
  checkIn: "M3 12h5l3-7 3 14 3-7h4",
  climbing: "M2 20 11 4l6 10 2-4 3 10H2Zm6-10 3 2 3-2",
  conditioning: "M13 2 4 14h7l-1 8 10-12h-7l1-8Z",
  mobility: "M14 5a2 2 0 1 0 0 .01ZM4 15l5-5 4 3 4-3m-8 0 2 6-4 5m4-5h6l3 5",
  rest: "M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z",
  workout: "M5 4h14v16H5zm4 5h6m-6 4h6m-6 4h3",
  warning: "M12 3 22 21H2L12 3Zm0 6v5m0 4h.01",
};

export const AppIcon = ({ name, size = 20 }: { name: keyof typeof paths; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path
      d={paths[name]}
      fill={name === "brand" ? "currentColor" : "none"}
      stroke={name === "brand" ? "none" : "currentColor"}
      strokeWidth={name === "more" ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const Wordmark = () => (
  <span className="app-wordmark">
    <span className="app-mark">
      <AppIcon name="brand" size={25} />
    </span>
    Paideuo
  </span>
);
