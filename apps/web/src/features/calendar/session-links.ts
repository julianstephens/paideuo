export const sessionCalendarUrl = (date: string, sessionId: string, editResults = false) =>
  `/schedule?${new URLSearchParams({ view: "week", date, session: sessionId, ...(editResults ? { log: "true" } : {}) })}`;

export const selectedCalendarSession = <Session extends { id: string }>(
  sessions: Session[] | undefined,
  params: URLSearchParams,
) => {
  const id = params.get("session");
  return sessions?.find((session) => session.id === id);
};
