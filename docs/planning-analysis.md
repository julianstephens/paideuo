# Planning Analysis (#92)

Analysis is the canonical desktop hub; legacy metrics and weekly-review URLs preserve query/hash and identifiers. Existing metric reports and weekly review persistence remain in place. The authenticated metrics report accepts opt-in analysis=true; weekly review responses add analysis evidence based on the actual source-week group, including moved sessions. Existing service/MCP metrics remain compatible; period normalization and verified V2 track evidence are additive.

The mockup's compliance, volume, session RPE and aerobic-time cards use recorded report data. Volume is explicitly measured set load × numeric reps, converting lb to kg, not an estimate of total volume. Coverage by component classification is measurement coverage, not component execution adherence, which is not established by the source model. Rest dates are counted, not assigned a fabricated adherence percentage. Current-block shortcut selects the dated block if available, otherwise the existing first-block fallback. Last six weeks includes the current partial week. JSON export uses the current report. Existing metric chart legends and detailed text values remain available. Planning actions link to existing schedule, review and block editors; no automatic progression recommendations.

Canonical evaluation from #112 supplies outcome states; not-reached cues are shown only where a finite planned horizon and known actual horizon establish them, and never included in coverage. Missing HR and local-only sync are not inferred from timing; source workout links expose existing recording details. Existing measurements utility and exercise analysis are retained. UI follows existing Chakra theme, not a pixel-exact recreation. No backend review state added.

## Mockup reconciliation

The overview uses compact quick filters and export in a single toolbar, four summary cards, a 1.75:1 duration/adherence row, then next-week insights and contextual actions. Advanced filters and detailed existing charts remain accessible in disclosures. Default to the active program's block when available. Strength/aerobic focus filters whole matching workouts in the backend before totals, periods and evidence are derived; mixed workout time and session RPE are not apportioned. Recovery/nutrition observations remain owner/date scoped. Adherence by component category is the completed/due ratio of required workouts containing that category, not proof of individual component completion. Mixed workouts appear at most once per category, and scheduled rest dates are counts, not success percentages. Measurement coverage is separate and retains canonical #112 semantics. Insight rows present actual category adherence and contextual prompts rather than asserting progression readiness. JSON export includes the selected focus. No historical or synthetic component completion data introduced.

## Cycle-relative analysis and review

Program and block metrics use the audited published cycle windows, while weekly
and custom date views remain independent calendar reports. Every summary with a
valid date window includes calendar-day normalization: planned and recorded
actual minutes and measured session load divided by inclusive civil days.
Rest and future days remain in this denominator; authored protected-rest days are counted separately from workout adherence; missing measurements remain
null and coverage counts are shown alongside totals.

Native microcycle review links use a stable namespaced hash of the published
cycle instance key and reviewed civil-date boundary. The existing owned review-note collection can persist these
opaque keys without a migration or a collision with legacy week IDs. Migrated
GPP retains its original weekly review IDs and uses the same audited group
assignment as block analysis. Saved native notes retain their reviewed window;
if the current publication cannot supply that window, training attribution is
unavailable rather than silently remapped.

Track evidence in cycle/program reports maps verified publication members to
recorded component identities and active timer sections. One composed execution
counts once in the session summary. Each contribution and component is
attributed to its track, but shared session RPE/load is never split. Missing
section active durations are not inferred from elapsed time or prescriptions;
unattributed active time is reported against the measured session timer total.
Historical V1 evidence without proven track provenance stays outside track
totals. Recovery protocol adherence, explicit component lifecycle and advanced
progression remain separately governed by #120–#123 and #136.
