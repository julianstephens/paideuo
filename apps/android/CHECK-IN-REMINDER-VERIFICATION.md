# Android check-in shortcut and reminder

## Scope

- The existing contextual **Measure** quick action on Today/training and rest-day cards is now **Check-in**. **Log a meal** remains the second quick action; the dedicated Measure tab and standalone measurement flow remain available.
- The Today header menu opens **Settings**, containing an account-specific local **Daily check-in reminder** switch and time picker (default 8:00 PM, disabled).
- The app schedules a one-shot AlarmManager wakeup for the next occurrence of the selected local time, then reschedules after delivery, reboot, device time/timezone change, or app update. It does **not** require an always-running process, backend task, or network connection.
- On Android 13+, enabling prompts for `POST_NOTIFICATIONS`. Denied permission is shown in Settings, without pretending reminders are delivered.
- Exact alarms are used only if already authorized; otherwise Android may delay the reminder. The app does not request broad exact-alarm special access.
- The notification is generic and taps directly into the Check-in tab for today after sign-in. No personal health values are embedded in the notification.
- Enabled/time are device-local and scoped to the account. Sign-out or session expiration cancels the active alarm and displayed reminder; another account's stored preferences are not reused.

## Acceptance checklist

1. Open Today with and without a prescribed rest day. The bottom actions are **Check-in** and **Log a meal**; the former opens today's check-in editor. Confirm the Measure tab remains available.
2. Open **Today → TRAIN menu → Settings**. Enable the reminder, select a time a few minutes ahead; close and reopen the app. Confirm setting persistence.
3. Grant Android notification permission and await delivery. Tap the notification: Paideuo opens **Check-in** for the current day. No check-in is automatically submitted.
4. Disable the reminder, reschedule a new time, and check that the previous alarm is canceled and only the latest alarm remains.
5. Deny notification permission, verify the screen explains the blocked status, then grant permission in system settings and return.
6. Restart the device, change time zone and device time, and verify rescheduling based on local wall-clock time. Test DST transitions where possible.
7. Sign out and verify the alarm is canceled; sign into a different owner and verify preferences and alarms do not leak between accounts.
8. Test Android Doze/battery optimization: when exact-alarm access isn't granted, verify possible delivery delays are communicated.
9. Test TalkBack, font scaling and small screens for the Settings switch, time picker and quick actions.

## Checks

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

Unit tests cover local-time calculations, DST and account-specific stored preferences. These do not establish delivery reliability on a real device. Manual Android notification acceptance remains required.
