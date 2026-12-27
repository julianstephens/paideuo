package cloud.cyborgdev.paideuo

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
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
    val period get() = TrainingPeriod.from(prescription?.trainingPeriod?.value ?: entry.trainingPeriod)
    val optional get() = prescription?.let { it.optional == true } ?: entry.optional
    val running get() = execution?.state in listOf(ExecutionState.active, ExecutionState.paused)
    val pending get() = execution?.state == ExecutionState.finished
    val done get() = pending || execution?.state == ExecutionState.synced || workout?.status == "completed" ||
        (workout == null && entry.status == "Completed")
    val planned get() = !done && !running && workout?.status == "planned"
    val canStart get() = planned && workout?.canStartFromCache() == true
    fun canStart(offline: Boolean) = canStart || (planned && !offline && workout?.canStartOnline() == true)
    val duration get() = prescription?.let { workoutDuration(it.plannedDurationMin, it.plannedDurationMax) } ?: entry.duration
    val plannedMinutes get() = prescription?.let { it.plannedDurationMax ?: it.plannedDurationMin } ?: 0L
    val displayMode get() = prescription?.let { if (it.sessionType.value == "climbing") "Climbing" else "Guided" }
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
    // Keep the full day in schedule order. Expand the main required prescription
    // (longest planned duration within the earliest required period), not an activation.
    val featured get() = sessions.firstOrNull { it.running } ?: sessions.firstOrNull { it.pending }
        ?: groups.firstOrNull { group -> group.sessions.any { it.planned && it.optional == false } }
            ?.sessions?.filter { it.planned && it.optional == false }?.maxByOrNull { it.plannedMinutes }
        ?: groups.firstOrNull { group -> group.sessions.any { it.planned } }
            ?.sessions?.filter { it.planned }?.maxByOrNull { it.plannedMinutes }
    fun featuredStatus(session: DayTrainingSession): String = when {
        session.planned && session.canStart -> {
            val ordered = groups.flatMap { it.sessions }
            if (ordered.takeWhile { it.entry.id != session.entry.id }.any { !it.done && it.optional != true }) "Planned"
            else "Up next"
        }
        else -> session.status
    }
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
    onRecovery: (() -> Unit)? = null,
) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding().padding(horizontal = 20.dp)) {
        PaideuoScreen(header = { PaideuoHeader() }, contentSpacing = 8.dp, footerDivider = false, footer = {
            DayMenuButton("Review & copy day’s prescriptions", plan.sessions.isNotEmpty(), modifier = Modifier.fillMaxWidth(), onClick = onReviewDay)
        }) {
            DayMenuHeading("Training menu", "SCHEDULE", date, plan.cycle?.let { dayCycleLabel(it.day, it.dayCount) }, onBack)
            if (loading && plan.sessions.isEmpty()) CircularProgressIndicator()
            if (plan.sessions.isEmpty() && !loading) {
                Text(if (offline) "No saved workouts for this date." else "No workouts scheduled.")
                WorkoutSecondaryButton("Refresh schedule", !offline, onClick = onRefresh)
            }
            if (onRecovery != null) WorkoutSecondaryButton("Review recovery", onClick = onRecovery)
            if (plan.sessions.isNotEmpty()) {
                DaySummaryCard(plan)
                if (offline) Surface(shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surfaceVariant) {
                    Text(if (plan.sessions.any { it.canStart || it.running }) "Offline · cached workouts available" else "Offline · showing saved workouts",
                        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 5.dp),
                        color = PaideuoPale, style = MaterialTheme.typography.bodySmall)
                }
                if (!plan.allPrescriptionsAvailable) Text("Some prescriptions are unavailable. Refresh to review the complete day.", style = MaterialTheme.typography.bodySmall)
                for (group in plan.groups) {
                    DayGroupHeading(group, plan.grouped)
                    for (session in group.sessions) {
                        if (session == plan.featured) {
                            FeaturedDaySession(session, plan.featuredStatus(session), action, offline,
                                otherOpenId != null && otherOpenId != session.entry.id,
                                activeElapsedMs.takeIf { session.running }, { onStart(session) },
                                { session.execution?.let(onSync) }, { onDetail(session) }, onRefresh)
                        } else CompactDaySession(session, group.sessions.any { it.optional == false }) { onDetail(session) }
                    }
                }
            }
        }
    }
}

internal fun dayCycleLabel(day: Int, dayCount: Int) = "Day ${day.toString().padStart(2, '0')} of ${dayCount.toString().padStart(2, '0')}"

@Composable
internal fun DayMenuHeading(title: String, back: String, date: LocalDate, cycleLabel: String?, onBack: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onBack)
            .heightIn(min = 24.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("‹ $back", color = PaideuoMint, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        }
        Text(title, style = MaterialTheme.typography.headlineLarge.copy(fontSize = 33.sp, lineHeight = 38.sp))
        Text(listOfNotNull(date.format(DateTimeFormatter.ofPattern("EEEE, MMMM d")),
            cycleLabel).joinToString(" · "),
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp))
    }
}

@Composable
private fun DaySummaryCard(plan: DayTrainingPlan) {
    DayMenuPanel(padding = 12, spacing = 8) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f)) {
                Text(plan.cycle?.cycleName ?: "Today's training", style = MaterialTheme.typography.titleMedium)
                val required = dayDuration(plan.required)
                val optional = dayDuration(plan.optional)
                val label = listOfNotNull(
                    required?.let { if (plan.optional.isEmpty()) "$it · ${plan.required.size} required sessions" else "$it required" }
                        ?: "${plan.required.size} required".takeIf { plan.required.isNotEmpty() },
                    optional?.let { if (plan.required.isEmpty()) "$it optional" else "+$it optional" } ?: "${plan.optional.size} optional".takeIf { plan.optional.isNotEmpty() },
                ).joinToString(" · ")
                if (label.isNotBlank()) Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (plan.required.isNotEmpty()) Column(horizontalAlignment = Alignment.End) {
                Text("${plan.requiredDone}/${plan.required.size}", style = MaterialTheme.typography.headlineSmall.copy(fontSize = 23.sp, lineHeight = 26.sp), color = PaideuoMint)
                Text(if (plan.required.any { it.pending }) "finished locally" else "required done",
                    style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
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
        Text(if (grouped) group.period.label else "Today's sessions", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge.copy(fontSize = 20.sp, lineHeight = 24.sp))
        val required = group.sessions.count { it.optional == false }
        val optional = group.sessions.count { it.optional == true }
        val count = if (!grouped) "${group.sessions.size} sessions" else
            listOfNotNull("$required required".takeIf { required > 0 }, "$optional optional".takeIf { optional > 0 }).joinToString(" · ")
        val meta = if (grouped) listOfNotNull(dayDuration(group.sessions), count.takeIf { it.isNotBlank() }).joinToString(" · ") else count
        Text(meta, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
            textAlign = TextAlign.End)
    }
}

@Composable
private fun CompactDaySession(session: DayTrainingSession, showOptional: Boolean, onDetail: () -> Unit) {
    Surface(onClick = onDetail, modifier = Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            WorkoutTile(session.entry.type)
            Column(Modifier.weight(1f)) {
                Text(session.entry.title, style = MaterialTheme.typography.titleMedium.copy(fontSize = 15.sp, lineHeight = 19.sp))
                Text(listOfNotNull(session.duration, session.displayMode, "Optional".takeIf { showOptional && session.optional == true }).joinToString(" · "),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
            val label = when {
                session.done && !session.pending -> "✓ Completed"
                session.optional == true && session.canStart -> "Not started"
                else -> session.status
            }
            Text(label, color = when {
                session.done && !session.pending -> PaideuoMint
                session.optional == true -> Color(0xFFC7B8FF)
                session.canStart -> PaideuoMint
                else -> PaideuoPale
            }, style = MaterialTheme.typography.labelSmall)
            Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 22.sp)
        }
    }
}

// Movement in climbing sessions follows the paper-first workflow. This is display guidance,
// not a persisted tracking mode or a change to execution/evidence policy.
private fun PrescriptionComponent.menuMode(p: PrescriptionSnapshot): String = when {
    optional == true -> "Optional"
    p.sessionType.value == "climbing" && classification?.value == "movement" -> "Notebook"
    else -> "Guided"
}

@Composable
private fun FeaturedDaySession(session: DayTrainingSession, featuredStatus: String, action: ExecutionActionState, offline: Boolean, blocked: Boolean,
                               elapsed: Long?, onStart: () -> Unit, onSync: () -> Unit, onDetail: () -> Unit, onRefresh: () -> Unit) {
    val p = session.prescription
    val execution = session.execution
    val progress = execution?.progress
    DayMenuPanel(highlighted = true, padding = 13, spacing = 5) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(session.entry.title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge.copy(fontSize = 19.sp, lineHeight = 23.sp))
            Text(featuredStatus.uppercase(), color = PaideuoMint, style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp))
        }
        val elapsedLabel = (elapsed ?: execution?.elapsedMs)?.let { "${it / 60_000} min" }
        val meta = when {
            session.pending -> listOfNotNull(elapsedLabel, progress?.sessionRpe?.let { "RPE ${it.targetNumber()}" })
            session.running -> listOfNotNull(elapsedLabel?.let { "$it elapsed" }, p?.let {
                "${it.components.indices.count { index -> progress?.component(index)?.status == ComponentStatus.Complete }}/${it.components.size} components"
            })
            else -> listOfNotNull(session.duration, session.displayMode ?: session.entry.type?.titleLabel(), "Optional".takeIf { session.optional == true })
        }
        Text(meta.joinToString(" · "), color = PaideuoPale, style = MaterialTheme.typography.bodySmall)
        HorizontalDivider(color = PaideuoTrack)
        p?.components?.forEachIndexed { index, component ->
            val result = progress?.component(index)
            val completed = result?.status == ComponentStatus.Complete
            val actual = result?.durationMin?.let { "$it min" }
            val target = workoutDuration(component.durationMin, component.durationMax)
                ?: component.summary(compact = true).takeIf { it.isNotBlank() }
            val summary = when {
                result?.status == ComponentStatus.Skipped -> "Skipped"
                completed -> listOfNotNull(actual, "✓").joinToString(" ")
                session.pending -> actual ?: "—"
                session.running && progress?.selected == index -> target?.let { "$it target" } ?: "—"
                else -> actual ?: target ?: "—"
            }
            val mode = component.menuMode(p)
            val notebook = mode == "Notebook"
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(component.name, Modifier.weight(1.3f), style = MaterialTheme.typography.bodySmall)
                Text(summary, Modifier.weight(0.9f), style = MaterialTheme.typography.labelSmall, color = PaideuoPale)
                Text(mode,
                    Modifier.weight(0.7f), textAlign = TextAlign.End, style = MaterialTheme.typography.labelSmall,
                    color = if (notebook) PaideuoMint else MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (blocked && session.planned) Text("Finish the open workout before starting another.", style = MaterialTheme.typography.bodySmall)
        if (session.pending && offline) Text("Saved on this device. Syncs when you reconnect.", style = MaterialTheme.typography.bodySmall)
        val label = when {
            session.pending -> "Retry sync"
            session.running -> "Resume workout"
            session.canStart -> "Start workout"
            session.canStart(offline) -> "Download & start"
            else -> "Refresh"
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            DayMenuButton(label, enabled = !action.busy && when { session.pending -> !offline; session.running -> true; session.canStart(offline) -> !blocked; else -> !offline },
                primary = true, modifier = Modifier.weight(1.1f),
                onClick = when { session.pending -> onSync; session.running || session.canStart(offline) -> onStart; else -> onRefresh })
            DayMenuButton(if (session.pending) "Review results ›" else "Prescription ›", modifier = Modifier.weight(0.9f), onClick = onDetail)
        }
        action.error?.takeIf { action.sessionId == session.entry.id }?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
internal fun DayMenuPanel(highlighted: Boolean = false, padding: Int, spacing: Int, accent: Color? = null, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier = Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large,
        color = if (highlighted) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
        border = BorderStroke(1.dp, if (highlighted) Color(0xFF245653) else MaterialTheme.colorScheme.outlineVariant)) {
        Column(Modifier.then(if (highlighted) Modifier.scheduleWave() else Modifier)
            .then(if (accent != null) Modifier.drawBehind {
                drawLine(accent, Offset(1.5.dp.toPx(), 0f), Offset(1.5.dp.toPx(), size.height), strokeWidth = 3.dp.toPx())
            } else Modifier).padding(padding.dp),
            verticalArrangement = Arrangement.spacedBy(spacing.dp), content = content)
    }
}

@Composable
internal fun DayMenuButton(label: String, enabled: Boolean = true, primary: Boolean = false,
                          modifier: Modifier = Modifier, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled, modifier = modifier.heightIn(min = 40.dp),
        shape = MaterialTheme.shapes.medium, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 7.dp),
        colors = if (primary) ButtonDefaults.buttonColors() else ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant, contentColor = MaterialTheme.colorScheme.onSurface),
        border = if (primary) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Text(label, style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.sp, lineHeight = 16.sp), textAlign = TextAlign.Center)
    }
}

@Composable
internal fun DayPrescriptionsScreen(date: LocalDate, plan: DayTrainingPlan, onBack: () -> Unit) {
    val clipboard = LocalContext.current.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding().padding(horizontal = 20.dp)) {
        PaideuoScreen(header = { PaideuoHeader() }, contentSpacing = 10.dp, footerDivider = false, footer = {
            DayMenuButton("Copy full day", plan.allPrescriptionsAvailable, primary = true, modifier = Modifier.fillMaxWidth()) {
                clipboard.setPrimaryClip(ClipData.newPlainText("Day prescriptions", plan.copyText(date)))
            }
        }) {
            DayMenuHeading("Day prescriptions", "TRAINING MENU", date, plan.cycle?.let { dayCycleLabel(it.day, it.dayCount) }, onBack)
            if (!plan.allPrescriptionsAvailable) Text("The full day cannot be copied until all prescriptions are available.")
            for (group in plan.groups) {
                if (plan.grouped) DayGroupHeading(group, true)
                group.sessions.forEach { session ->
                    DayMenuPanel(padding = 12, spacing = 6) {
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
                                Text(listOf(component.name, summary, component.menuMode(p)).filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                                if (component.instructions.isNotBlank()) Text(component.instructions, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
            }
        }
    }
}

