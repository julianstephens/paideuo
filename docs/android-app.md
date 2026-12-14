# Android app guide

Paideuo for Android is the companion to the [web training planner](reference.md). Use the web app to build programs and schedule workouts; use Android at the gym to follow those prescriptions, record actual work, log daily recovery and meals, and review your results. Both clients use the same Paideuo account.

The Android app is distributed as an APK through [GitHub Releases](https://github.com/julianstephens/paideuo/releases), rather than through the Play Store. Features described here reflect the current Android source; an older installed APK may have a different layout. Check the release tag when comparing the app to this guide.

## Install and sign in

1. Open [Paideuo releases](https://github.com/julianstephens/paideuo/releases) on your Android device and download the **signed** `paideuo-v<version>.apk` asset for the release you want. Do not install an `unsigned` APK.
2. Open the downloaded APK and approve installation from that source if Android asks. The app requires Android 8.0 (API 26) or later.
3. Open Paideuo and sign in with the same account you use on the website. Your scheduled sessions appear in **Today**.
4. If upgrading an existing installation, install an APK signed with the same release signing key. Android will reject an update signed by a different key.

You can also install a downloaded release from a computer with Android Debug Bridge:

```sh
adb install -r paideuo-v<version>.apk
```

You need an account on a running Paideuo instance and a network connection for the initial sign-in and schedule download. The application can retain locally saved workout execution state; it is **not** a fully offline copy of the web planner.

For Android Studio builds and emulator testing, see the [Android development README](https://github.com/julianstephens/paideuo/blob/main/apps/android/README.md).

## Find your way around

The main navigation contains four destinations:

| Screen       | What you can do                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| **Today**    | Browse dates, see scheduled workouts and rest days, open or resume a session, and use the quick actions. |
| **Meals**    | View and record food or meals for a selected date.                                                       |
| **Check-in** | Record daily recovery and wellness observations.                                                         |
| **Measure**  | Enter standalone performance measurements separately from a workout.                                     |

On Today, the two quick actions are **Check-in** and **Log a meal**. **Measure** has its own navigation destination; it is not the Check-in action.

Tap a workout to inspect its prescription, begin a workout, resume a previously started attempt, or review saved results. A rest day is identified as such and is not a strength workout to complete.

**Settings** is in the menu at the top of Today, along with **Sign out**.

## Record a workout at the gym

1. From **Today**, select the scheduled session and then **Start workout**. For a previously started session, use **Resume workout**.
2. Read the **current exercise** heading and prescribed targets. The selected component and its recorded set count indicate where you are within the workout.
3. For a strength component, review the prescribed sets and repetitions. Enter what you **actually performed**, not necessarily what was planned. If you used an added weight, enter the load and select **lb** or **kg**. Per-set RPE is available when needed; it should not be interpreted as required for every movement.
4. Use **Log set** to save each performed set. The set count and recorded-set list are the source of truth. If you logged an incorrect set, use the set controls to edit or remove it.
5. Continue through subsequent components. Timed components may have a separate timer and observation cues. You can pause or resume the workout, and a rest timer may appear between prescribed sets.
6. Open **Finish workout** / **Review workout** when the session is complete. Check the recorded sets and component results, enter any session-level effort or notes, and save the completion.

**Logging a set and finishing a component are different operations.** A completed component means you are finished with that part of the session; it does not imply that every prescribed set was performed. Before saving the final review, check that each performed set has an actual recorded result. A session with three prescribed sets and only two logged sets should show **two**, not three, performed sets.

When the final prescribed strength set is logged, the current workflow can advance to the next unfinished component. **Finish exercise** can also move forward without inventing missing sets; a partial-set finish requires confirmation.

### Load history

For a strength exercise, the app can show its last logged load from earlier completed workouts. This is a reference for choosing today's weight, **not** a prescribed value or an automatic entry. Previously recorded units are shown as stored. A history lookup needs an available server connection and previously synchronized results.

Stable exercise identities and an expandable per-exercise history are being developed separately. Until those changes ship, a legacy lookup may rely on the exercise name and may not distinguish similarly named variations. See [the exercise-library development issue](https://github.com/julianstephens/paideuo/issues/82).

### Timers, rest, and measurements

A workout can contain strength, mobility and aerobic components. Some aerobic prescriptions include sampling protocols that prompt for measurements at designated points. Follow the on-screen cue to enter the available workload, RPM, talk-test or other requested observations. Missed or skipped measurements need not be fabricated.

During an active timed workout, **Keep screen awake** can be changed in the session menu. Android may also show a workout notification so you can return to the timer. Notification permission affects whether notifications appear, not whether the workout itself can be used.

After recording a session, the workout review and local execution state help you verify the result before synchronization. Results saved on the device are not necessarily already on the server. Check whether the session says **Saved on this device**, **Not synced**, or **Synced**, especially after using the app offline.

## Check in and set a daily reminder

Use **Check-in** to record the day's recovery observations, such as sleep or energy, according to the fields enabled in your account's check-in preferences.

To schedule a local daily prompt:

1. From **Today**, open the top menu and choose **Settings**.
2. Turn on **Daily check-in reminder**.
3. Tap **Reminder time** and choose the time you want.
4. On Android 13 or later, allow Paideuo notifications when prompted. If permission was previously denied, use **Open notification settings** on the Settings page to change it in Android.
5. Tap the notification when it appears to open that day's Check-in screen; you must still enter and submit the check-in yourself.

Reminders are **optional**, off by default, and saved locally on the device for the active account. They follow the phone's local time and are rescheduled after reboot or timezone changes. Android battery restrictions may delay delivery if exact alarms are unavailable. Signing out cancels the active account's reminder. Configuring a reminder on one phone does not automatically configure another phone.

## Log food and standalone measurements

Use **Log a meal** from Today, or open **Meals**, to enter food consumed on the relevant date. This is separate from planning food on the web. The website provides the larger food bank, recipe, meal-planning and nutrition reporting workflows; see [Overview](reference.md#plan-meals-and-track-nutrition).

Use **Measure** for standalone tests or performance measurements. These are separate from an aerobic component's within-workout observations and from daily Check-in entries.

## Review workout heart rate

The Android app can import heart-rate recordings from **Health Connect** on the same device when compatible records and permissions are available:

1. Complete and synchronize a workout that has valid start and stop times.
2. Open the completed session and select **Import heart rate from Health Connect**.
3. Grant the requested Health Connect read access to heart-rate and exercise-session data.
4. **Preview on-device recording** and inspect the source, time coverage and sample counts.
5. Select **Import** to upload the selected recording to Paideuo. Importing is an explicit action, not automatic background monitoring.

Open **Workout heart rate** on a recorded session to inspect its average, peak and timeline. Where available, use **Edit component ranges** to associate portions of the recording with workout components. Different recording providers remain distinct rather than being combined into one invented trace.

The app does not collect heart rate continuously itself. It reads existing recordings from Health Connect when permission is granted and you request an import. The connected provider may take time to write data into Health Connect, and not every workout has a usable recording.

See [Workout reference](workout-reference.md#review-heart-rate) for the web-side recording and review workflow.

## Troubleshooting

| Problem                             | What to check                                                                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No scheduled workouts               | Confirm you signed into the same account and date used to schedule the program on the web. Refresh when connected.                                       |
| Workout says **Not synced**         | Reconnect and retry synchronization. Verify the completed workout in web **Schedule**.                                                                   |
| Duplicate or missing sets           | Review the current recorded set count and individual set history. Edit/delete an incorrect result and verify final review before saving.                 |
| No previous load                    | The exercise may have no synchronized completed load, or its name/identity may not match historical records.                                             |
| No check-in notification            | Confirm the reminder is enabled, system notifications are allowed, the selected time is correct, and battery restrictions may delay delivery.            |
| Health Connect import finds nothing | Confirm compatible records exist on the same phone, grant read permissions, and check that the recording overlaps the completed workout's timing window. |
| APK won't install                   | Check Android version and use a signed release APK. Updating an installed version requires a matching signing certificate.                               |

For questions about programming a workout rather than recording it, use the [Program reference](program-reference.md) and [Workout reference](workout-reference.md).
