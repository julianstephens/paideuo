# Workout reference

Open a workout in **Train → Calendar** to see what is prescribed, log what you did, or review a completed session. For workouts that repeat across a training block, start with the [Program reference](program-reference.md). To perform and record workouts on a phone, use the [Android app guide](android-app.md#record-a-workout-at-the-gym).

## Create or edit a workout

Use the add-workout control on a Calendar date to create a one-off workout. To edit a planned workout, open **More actions → Edit workout**. For changes to future weeks in a program, edit the prescriptions in the block and review the resulting calendar changes from the program page.

| Prescription field        | What to enter                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| Title and session type    | A recognizable workout name and the type of training it covers.                                |
| Planned duration and RPE  | A target or range for minutes and effort. RPE is your rating of perceived exertion.            |
| Components                | The parts of the workout and their targets, such as sets, reps, load, or time where supported. |
| Routines                  | Reusable groups of components you can insert into a prescription.                              |
| Aerobic sampling protocol | When to collect cycling workload or talk-test observations for an aerobic component.           |

Use a **Library** template to start from an existing prescription. If you link the workout to the template, it follows future Library edits. Linking replaces the workout details and keeps its saved notes.

## Log a workout

1. Open the workout and select **Log workout**. Use **Past workouts to resolve** in Calendar to find an earlier session.
2. Enter the actual duration, session RPE on a 1–10 scale, and any notes. Record component results for the work you did. Available fields depend on the component and can include load, rounds, running or walking minutes, and observations.
3. For a timed workout, select **Start workout timer** and use **Start section** to track component or routine sections. Use **Resume log** to return to the timer from Calendar. Stop the timer before saving. The recorded time supplies the actual duration.
4. If a component has a sampling protocol, follow the cues described below.
5. Select **Save completion**. Open the completed workout to review actual duration, effort, session load, component results, and saved timing where available.

Use **Edit completion details** to correct a completed workout and **Save completion details** to apply the edit.

### Recording sets in the Android app

The Android companion can record strength sets individually, including performed reps, load (lb or kg) when applicable, optional per-set RPE and notes. Use **Log set** for every performed set; do not equate finishing a component with recording all its prescribed sets. Review the actual results before saving the session and check whether the workout has synchronized with the server. For the complete step-by-step workflow, see [Record a workout at the gym](android-app.md#record-a-workout-at-the-gym).

## Aerobic sampling protocols

In the workout prescription, add or edit an **Aerobic** component. Choose an **Aerobic sampling protocol** and save the workout. For intervals, set the work and recovery segments or the interval targets so cues follow the workout structure.

| Protocol                        | What to record                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Short continuous cycling**    | Cycling workload and a talk test every 5 minutes.                                                                                                                          |
| **Long endurance cycling**      | Cycling workload and a talk test every 10 minutes.                                                                                                                         |
| **15-minute cycling benchmark** | Workload every 3 minutes and a talk test every 5 minutes. Record the bike, resistance, and target RPM to compare efforts with the same setup.                              |
| **Cycling work intervals**      | Watts at each full minute, up to 4 minutes per work interval for the first 4 intervals. RPM and resistance apply to the whole interval and can be updated from any minute. |
| **Outdoor walking**             | A talk test every 5 or 10 minutes, depending on the selected interval.                                                                                                     |
| **Uphill walking intervals**    | A talk test at the end of each uphill work and recovery segment.                                                                                                           |
| **Run-walk**                    | Log running and walking minutes in the component results. This protocol has no timed cues.                                                                                 |

Start the workout timer and select the aerobic component as the active section. **Workout details** shows the prescription while the timer runs. The selected protocol appears above the observation controls. **Change protocol** keeps your earlier draft if you switch back. Only the selected protocol is saved with the completed workout.

Cue times are relative to the component’s work time, after any leading warm-up. Select **Log sample** at a cue or **Add observation** for a manual entry. Enter any measurements you have and select **Save observation**. For a talk test, record whether speaking felt comfortable, uncertain or noticeably uncomfortable, or uncomfortable. Use **Skip cue** to dismiss a prompt.

Open **Observations** to review, edit, or remove an entry. After cycling work intervals or uphill walking intervals, **Missed cues** lets you backfill individual observations. You can save the workout with any observations you collected, even if you skipped intervals. For cycling, enter **Console average watts** if available. Saved measurements appear in the completed workout and in **Weekly review**.

## Reschedule, skip, or delete

- Select **More actions → Reschedule** to move a planned workout to another date.
- A past planned workout stays overdue until you log it, reschedule it, or explicitly skip it. Select **Mark skipped** if you did not train. You can still log a skipped workout later, or select **Restore to schedule** for a skipped workout that is still upcoming.
- Select **More actions → Delete workout** to remove the workout. Confirm the deletion in the dialog.

## Review heart rate

Connect your account in **Settings → Google Health** if the integration is available on your instance. After saving a workout, open its **Heart rate** section. Review or link the matching Google Health exercise where offered, then select **Sync heart rate** when the workout is eligible. If automatic sync is enabled, the section can show the next scheduled attempt.

A saved recording shows the heart-rate trace for the workout. Use component ranges to inspect the relevant intervals and adjust the ranges when needed. **Remove recording** clears the saved recording from the workout.


For importing an existing recording from Health Connect on an Android phone, see [Review workout heart rate in the Android app](android-app.md#review-workout-heart-rate).
