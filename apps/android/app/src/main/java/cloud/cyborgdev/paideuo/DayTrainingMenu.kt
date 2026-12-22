package cloud.cyborgdev.paideuo

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import java.time.LocalDate
import java.time.format.DateTimeFormatter

internal enum class TrainingPeriod(val badge: String, val label: String) {
    Morning("AM", "Morning"), Evening("PM", "Evening"), Flexible("", "Flexible");
    companion object {
        fun from(value: String?) = when (value) {
            "am" -> Morning
            "pm" -> Evening
            else -> Flexible
        }
    }
}

internal data class DayTrainingSession(
    val entry: ScheduleEntry,
    val workout: CachedWorkout?,
    val execution: WorkoutExecution?,
) {
    val prescription: PrescriptionSnapshot? get() = execution?.prescription ?: workout?.prescriptionOrNull()
    val period get() = TrainingPeriod.from(prescription?.trainingPeriod?.value)
    val optional get() = prescription?.let { it.optional == true }
    val running get() = execution?.state in listOf(ExecutionState.active, ExecutionState.paused)
    val pending get() = execution?.state == ExecutionState.finished
    val done get() = pending || execution?.state == ExecutionState.synced || workout?.status == "completed"
    val planned get() = !done && !running && workout?.status == "planned"
    val canStart get() = planned && workout?.canStartFromCache() == true
    val duration get() = prescription?.let { workoutDuration(it.plannedDurationMin, it.plannedDurationMax) } ?: entry.duration
    val status get() = when {
        pending -> "Pending sync"
        running -> "In progress"
        done -> "Completed"
        canStart -> "Ready"
        planned -> "Not downloaded"
        else -> entry.status
    }
}

internal data class DayTrainingGroup(val period: TrainingPeriod, val sessions: List<DayTrainingSession>)
internal data class DayTrainingPlan(val sessions: List<DayTrainingSession>, val cycle: V2TrainingDay?) {
    val groups get() = TrainingPeriod.entries.mapNotNull { period ->
        sessions.filter { it.period == period }.takeIf { it.isNotEmpty() }?.let { DayTrainingGroup(period, it) }
    }
    val grouped get() = groups.size > 1
    val required get() = sessions.filter { it.optional == false }
    val optional get() = sessions.filter { it.optional == true }
    val requiredDone get() = required.count { it.done }
    val featured get() = sessions.firstOrNull { it.running } ?: sessions.firstOrNull { it.pending }
        ?: groups.flatMap { it.sessions }.firstOrNull { it.planned && it.optional == false }
        ?: groups.flatMap { it.sessions }.firstOrNull { it.planned }
    val allPrescriptionsAvailable get() = sessions.isNotEmpty() && sessions.all { it.prescription != null }
}

internal fun ScheduleState.dayTrainingPlan(unfinished: WorkoutExecution?, executions: List<WorkoutExecution>): DayTrainingPlan {
    val day = date.toString()
    val summary = todaySummary(unfinished, executions)
    val local = executions.filter { it.scheduledDate == day }.associateBy { it.sessionId }.toMutableMap()
    summary.openWorkout?.takeIf { it.scheduledDate == day }?.let { local[it.sessionId] = it }
    // Work from the reconciled schedule summary, which suppresses only exact
    // acknowledged legacy history duplicates. An active local session may not
    // have a current calendar row, so explicitly retain that identity.
    val visible = (listOfNotNull(summary.featured) + summary.upcoming + summary.history).associateBy { it.id }
    val cached = workouts.filter { it.date == day && it.status != "rest" }.associateBy { it.sessionId }
    val ids = (cached.keys.filter { it in visible || it == summary.openWorkout?.sessionId } +
        visible.keys + listOfNotNull(summary.openWorkout?.takeIf { it.scheduledDate == day }?.sessionId)).distinct()
    val sessions = ids.mapNotNull { id ->
        val attempt = local[id]
        val workout = cached[id]
        val entry = visible[id] ?: attempt?.let {
            val p = it.prescription
            ScheduleEntry(id, day, p.title, p.sessionType.value, workoutDuration(p.plannedDurationMin, p.plannedDurationMax), "In progress")
        } ?: return@mapNotNull null
        DayTrainingSession(entry, workout, attempt)
    }
    val contexts = nativeContext?.takeIf { it.date == day }?.workouts.orEmpty()
        .filter { context -> sessions.any { it.entry.id == context.sessionId } }
    val cycle = contexts.firstOrNull()?.takeIf { first ->
        contexts.all { it.cycleName == first.cycleName && it.day == first.day && it.dayCount == first.dayCount }
    }
    return DayTrainingPlan(sessions, cycle)
}

internal fun dayDuration(sessions: List<DayTrainingSession>): String? {
    if (sessions.isEmpty()) return null
    val snapshots = sessions.map { it.prescription ?: return null }
    if (snapshots.any { it.plannedDurationMin == null }) return null
    val low = snapshots.sumOf { it.plannedDurationMin ?: 0L }
    if (snapshots.any { it.plannedDurationMax == null }) return "$low+ min"
    val high = snapshots.sumOf { it.plannedDurationMax ?: 0L }
    return workoutDuration(low, high)
}

internal fun DayTrainingPlan.copyText(date: LocalDate): String = buildString {
    appendLine(date.format(DateTimeFormatter.ofPattern("EEEE, MMMM d, yyyy")))
    cycle?.let { appendLine(it.compactCycleLabel()) }
    for (group in groups) {
        if (grouped) { appendLine(); appendLine(group.period.label.uppercase()) }
        group.sessions.forEach { session ->
            appendLine()
            if (session.optional == true) appendLine("Optional session")
            appendLine(session.prescription?.trainingMenuCopy() ?: "${session.entry.title} — prescription unavailable")
        }
    }
}.trim()

@Composable
internal fun DayTrainingMenuScreen(
    date: LocalDate,
    plan: DayTrainingPlan,
    offline: Boolean,
    loading: Boolean,
    action: ExecutionActionState,
    otherOpenId: String?,
    onBack: () -> Unit,
    onDetail: (DayTrainingSession) -> Unit,
    onStart: (DayTrainingSession) -> Unit,
    onSync: (WorkoutExecution) -> Unit,
    onReviewDay: () -> Unit,
    onRefresh: () -> Unit,
    activeElapsedMs: Long?,
) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding().padding(horizontal = 20.dp)) {
        PaideuoScreen(header = { PaideuoHeader() }, contentSpacing = 8.dp, footer = {
            WorkoutSecondaryButton("Review & copy day’s prescriptions", plan.sessions.isNotEmpty(), onClick = onReviewDay)
        }) {
            DayMenuHeading("Training menu", "SCHEDULE", date, plan, onBack)
            if (loading && plan.sessions.isEmpty()) CircularProgressIndicator()
            if (plan.sessions.isEmpty() && !loading) {
                Text(if (offline) "No saved workouts for this date." else "No workouts scheduled.")
                WorkoutSecondaryButton("Refresh schedule", !offline, onClick = onRefresh)
            }
            if (plan.sessions.isNotEmpty()) {
                DaySummaryCard(plan)
                if (offline) PaideuoPanel { Text("Offline · Showing saved workouts", color = PaideuoPale, style = MaterialTheme.typography.bodySmall) }
                if (!plan.allPrescriptionsAvailable) Text("Some prescriptions are unavailable. Refresh to review the complete day.", style = MaterialTheme.typography.bodySmall)
                for (group in plan.groups) {
                    DayGroupHeading(group, plan.grouped)
                    for (session in group.sessions) {
                        if (session == plan.featured) {
                            FeaturedDaySession(session, action, offline,
                                otherOpenId != null && otherOpenId != session.entry.id,
                                activeElapsedMs.takeIf { session.running }, { onStart(session) },
                                { session.execution?.let(onSync) }, { onDetail(session) }, onRefresh)
                        } else CompactDaySession(session) { onDetail(session) }
                    }
                }
            }
        }
    }
}

@Composable
private fun DayMenuHeading(title: String, back: String, date: LocalDate, plan: DayTrainingPlan, onBack: () -> Unit) {
    TextButton(onClick = onBack, contentPadding = PaddingValues(0.dp)) {
        PaideuoGlyph(PaideuoIcon.Back)
        Text(back, Modifier.padding(start = 6.dp))
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = MaterialTheme.typography.headlineLarge)
        Text(listOfNotNull(date.format(DateTimeFormatter.ofPattern("EEEE, MMMM d")),
            plan.cycle?.let { "Day ${it.day} of ${it.dayCount}" }).joinToString(" · "),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun DaySummaryCard(plan: DayTrainingPlan) {
    PaideuoPanel {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f)) {
                Text(plan.cycle?.cycleName ?: "Today's training", style = MaterialTheme.typography.titleMedium)
                val required = dayDuration(plan.required)
                val optional = dayDuration(plan.optional)
                val label = listOfNotNull(
                    required?.let { if (plan.optional.isEmpty()) "$it · ${plan.required.size} required" else "$it required" }
                        ?: "${plan.required.size} required".takeIf { plan.required.isNotEmpty() },
                    optional?.let { if (plan.required.isEmpty()) "$it optional" else "+$it optional" } ?: "${plan.optional.size} optional".takeIf { plan.optional.isNotEmpty() },
                ).joinToString(" · ")
                if (label.isNotBlank()) Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (plan.required.isNotEmpty()) Column(horizontalAlignment = Alignment.End) {
                Text("${plan.requiredDone}/${plan.required.size}", style = MaterialTheme.typography.headlineSmall, color = PaideuoMint)
                Text(if (plan.required.any { it.pending }) "finished locally" else "required done",
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (plan.required.isNotEmpty()) PaideuoProgress({ plan.requiredDone.toFloat() / plan.required.size })
    }
}

@Composable
private fun DayGroupHeading(group: DayTrainingGroup, grouped: Boolean) {
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (grouped && group.period.badge.isNotEmpty()) {
            val morning = group.period == TrainingPeriod.Morning
            Surface(shape = MaterialTheme.shapes.small, color = if (morning) Color(0xFF342B21) else Color(0xFF2B2941)) {
                Text(group.period.badge, Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                    style = MaterialTheme.typography.labelLarge, color = if (morning) Color(0xFFE8BD86) else Color(0xFFC7B8FF))
            }
        }
        Text(if (grouped) group.period.label else "Today's sessions", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
        val required = group.sessions.count { it.optional == false }
        val optional = group.sessions.count { it.optional == true }
        val count = if (!grouped) "${group.sessions.size} sessions" else
            listOfNotNull("$required required".takeIf { required > 0 }, "$optional optional".takeIf { optional > 0 }).joinToString(" · ")
        val meta = if (grouped) listOfNotNull(dayDuration(group.sessions), count.takeIf { it.isNotBlank() }).joinToString(" · ") else count
        Text(meta, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
            textAlign = androidx.compose.ui.text.style.TextAlign.End)
    }
}

@Composable
private fun CompactDaySession(session: DayTrainingSession, onDetail: () -> Unit) {
    Surface(onClick = onDetail, modifier = Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            WorkoutTile(session.entry.type)
            Column(Modifier.weight(1f)) {
                Text(session.entry.title, style = MaterialTheme.typography.titleMedium)
                Text(listOfNotNull(session.duration, "Optional".takeIf { session.optional == true }).joinToString(" · "),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
            Text(session.status, color = if (session.done && !session.pending || session.canStart) PaideuoMint else PaideuoPale,
                style = MaterialTheme.typography.labelSmall)
            PaideuoGlyph(PaideuoIcon.Forward)
        }
    }
}

@Composable
private fun FeaturedDaySession(session: DayTrainingSession, action: ExecutionActionState, offline: Boolean, blocked: Boolean,
                               elapsed: Long?, onStart: () -> Unit, onSync: () -> Unit, onDetail: () -> Unit, onRefresh: () -> Unit) {
    val p = session.prescription
    val execution = session.execution
    val progress = execution?.progress
    PaideuoPanel(highlighted = true, decoration = Modifier.scheduleWave()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(session.entry.title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            PaideuoStatus(if (session.planned && session.canStart) "Up next" else session.status)
        }
        val elapsedLabel = (elapsed ?: execution?.elapsedMs)?.let { "${it / 60_000} min" }
        val meta = when {
            session.pending -> listOfNotNull(elapsedLabel, progress?.sessionRpe?.let { "RPE ${it.targetNumber()}" })
            session.running -> listOfNotNull(elapsedLabel?.let { "$it elapsed" }, p?.let {
                "${it.components.indices.count { index -> progress?.component(index)?.status == ComponentStatus.Complete }}/${it.components.size} components"
            })
            else -> listOfNotNull(session.duration, session.entry.type?.titleLabel(), "Optional".takeIf { session.optional == true })
        }
        Text(meta.joinToString(" · "), color = PaideuoPale, style = MaterialTheme.typography.bodySmall)
        HorizontalDivider(color = PaideuoTrack)
        p?.components?.forEachIndexed { index, component ->
            val result = progress?.component(index)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(component.name, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                val summary = if (session.pending) result?.durationMin?.let { "$it min" }
                    ?: result?.status?.name else result?.durationMin?.let { "$it min" } ?: component.summary(compact = true).takeIf { it.isNotBlank() }
                if (summary != null) Text(summary, Modifier.weight(0.75f), style = MaterialTheme.typography.labelSmall, color = PaideuoPale)
                if (result?.status == ComponentStatus.Complete) PaideuoGlyph(PaideuoIcon.Check, tint = PaideuoMint)
                else if (component.optional == true) Text("Optional", style = MaterialTheme.typography.labelSmall)
            }
        }
        if (blocked && session.planned) Text("Finish the open workout before starting another.", style = MaterialTheme.typography.bodySmall)
        if (session.pending && offline) Text("Saved on this device. Syncs when you reconnect.", style = MaterialTheme.typography.bodySmall)
        val label = when {
            session.pending -> "Retry sync"
            session.running -> "Resume workout"
            session.canStart -> "Start workout"
            else -> "Refresh"
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = when { session.pending -> onSync; session.running || session.canStart -> onStart; else -> onRefresh },
                enabled = !action.busy && when { session.pending -> !offline; session.running -> true; session.canStart -> !blocked; else -> !offline },
                modifier = Modifier.weight(1f)) { Text(label) }
            WorkoutSecondaryButton(if (session.pending) "Review results" else "Prescription", modifier = Modifier.weight(1f), onClick = onDetail)
        }
        action.error?.takeIf { action.sessionId == session.entry.id }?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
internal fun DayPrescriptionsScreen(date: LocalDate, plan: DayTrainingPlan, onBack: () -> Unit) {
    val clipboard = LocalContext.current.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding().padding(horizontal = 20.dp)) {
        PaideuoScreen(header = { PaideuoHeader() }, contentSpacing = 10.dp, footer = {
            WorkoutPrimaryButton("Copy full day", plan.allPrescriptionsAvailable) {
                clipboard.setPrimaryClip(ClipData.newPlainText("Day prescriptions", plan.copyText(date)))
            }
        }) {
            DayMenuHeading("Day prescriptions", "TRAINING MENU", date, plan, onBack)
            if (!plan.allPrescriptionsAvailable) Text("The full day cannot be copied until all prescriptions are available.")
            for (group in plan.groups) {
                if (plan.grouped) DayGroupHeading(group, true)
                group.sessions.forEach { session ->
                    PaideuoPanel {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            WorkoutTile(session.entry.type)
                            Column(Modifier.weight(1f)) {
                                Text(session.entry.title, style = MaterialTheme.typography.titleMedium)
                                session.duration?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                                if (session.optional == true) Text("Optional", color = PaideuoPale, style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        val p = session.prescription
                        if (p == null) Text("Prescription unavailable")
                        else {
                            if (p.description.isNotBlank()) Text(p.description, style = MaterialTheme.typography.bodySmall)
                            if (p.notes.isNotBlank()) Text(p.notes, style = MaterialTheme.typography.bodySmall)
                            p.components.forEach { component ->
                                val summary = component.summary()
                                Text(listOf(component.name, summary).filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodyMedium)
                                if (component.instructions.isNotBlank()) Text(component.instructions, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
            }
        }
    }
}
