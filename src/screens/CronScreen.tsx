/**
 * Автозадачи — список, создание/редактирование, вкл/выкл, запуск сейчас.
 * Движок core/cron.ts; тик и выполнение идут в ChatScreen, пока приложение открыто.
 */
import React, { useCallback, useState } from "react";
import { Alert, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import Animated, { FadeIn } from "react-native-reanimated";
import { AppIcon } from "../design-system/components/AppIcon";
import { Button } from "../design-system/components/Button";
import Toggle from "../design-system/components/Toggle";
import { useApp } from "../store/AppStore";
import { useIsTablet } from "../layout/useIsTablet";
import { confirmDangerous } from "../core/confirm";
import { CronJob, loadJobs, nextRunAt, removeJob, runJobNow, setJobEnabled, upsertJob } from "../core/cron";

const fmtTime = (ms: number | null): string => {
  if (ms == null) return "—";
  const d = new Date(ms);
  return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

function inputStyle(theme: any, extra?: any) {
  return {
    borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    backgroundColor: theme.surface2, color: theme.text, fontSize: 13,
    paddingHorizontal: 12, paddingVertical: 9, ...extra,
  };
}

export function CronScreen({ navigation }: { navigation: any }) {
  const { theme, t } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", schedule: "", prompt: "" });
  const [err, setErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const list = await loadJobs();
    list.sort((a, b) => b.createdAt - a.createdAt);
    setJobs(list);
  }, []);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  const openNew = useCallback(() => {
    setEditingId(null);
    setForm({ name: "", schedule: "", prompt: "" });
    setErr(null);
    setFormOpen(true);
  }, []);

  const openEdit = useCallback((job: CronJob) => {
    setEditingId(job.id);
    setForm({ name: job.name, schedule: job.schedule, prompt: job.prompt });
    setErr(null);
    setFormOpen(true);
  }, []);

  const closeForm = useCallback(() => {
    setFormOpen(false); setEditingId(null); setErr(null);
  }, []);

  const save = useCallback(async () => {
    const name = form.name.trim();
    const schedule = form.schedule.trim();
    const prompt = form.prompt.trim();
    if (!name || !schedule || !prompt) { setErr("Заполни имя, расписание и промпт."); return; }
    const once = /^\d{4}-\d{2}-\d{2}/.test(schedule);
    const check = nextRunAt({ ...({} as CronJob), schedule, enabled: true, once, lastRunAt: null } as CronJob, Date.now());
    if (check === null) { setErr("Расписание не распознано. Пример: 30m, every 2h, 0 9 * * *, 2026-12-20T09:00."); return; }
    await upsertJob(editingId ? { id: editingId, name, schedule, prompt, once } : { name, schedule, prompt, once });
    setForm({ name: "", schedule: "", prompt: "" });
    setEditingId(null);
    setFormOpen(false);
    setErr(null);
    await reload();
  }, [form, editingId, reload]);

  const toggle = useCallback(async (job: CronJob, v: boolean) => {
    await setJobEnabled(job.id, v);
    await reload();
  }, [reload]);

  const runNow = useCallback(async (job: CronJob) => {
    const ok = await runJobNow(job.id);
    if (!ok) { Alert.alert("Автозадача", "Сначала включи задачу."); return; }
    Alert.alert("Автозадача", "Поставлена в очередь — выполнится на ближайшем тике, пока приложение открыто.");
  }, []);

  const remove = useCallback((job: CronJob) => {
    confirmDangerous("Удалить автозадачу?", job.name, async () => {
      await removeJob(job.id);
      if (editingId === job.id) closeForm();
      await reload();
    });
  }, [editingId, closeForm, reload]);

  const input = inputStyle(theme);
  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 10, flexDirection: "row", alignItems: "center" }}>
        {!isTablet && (
          <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={{ marginRight: 10 }} accessibilityLabel={t("back")}>
            <AppIcon name="arrow-left" size={22} color={theme.text} />
          </Pressable>
        )}
        <Text style={{ color: theme.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, flex: 1 }}>Автозадачи</Text>
        <Pressable onPress={openNew} hitSlop={10} style={{ width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: theme.surface2, borderWidth: 1, borderColor: theme.border }} accessibilityLabel="Новая автозадача">
          <AppIcon name="plus" size={18} color={theme.text} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
        {formOpen && (
          <Animated.View entering={FadeIn.duration(160)} style={{ padding: 14, borderRadius: 14, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, marginBottom: 14 }}>
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600", marginBottom: 10 }}>{editingId ? "Изменить автозадачу" : "Новая автозадача"}</Text>
            <TextInput value={form.name} onChangeText={(v) => setForm({ ...form, name: v })} placeholder="Название" placeholderTextColor={theme.mute} style={input} />
            <View style={{ height: 8 }} />
            <TextInput value={form.schedule} onChangeText={(v) => setForm({ ...form, schedule: v })} placeholder="30m · every 2h · 0 9 * * * · 2026-12-20T09:00" placeholderTextColor={theme.mute} autoCapitalize="none" style={input} />
            <View style={{ height: 8 }} />
            <TextInput value={form.prompt} onChangeText={(v) => setForm({ ...form, prompt: v })} placeholder="Что сделать?" placeholderTextColor={theme.mute} multiline textAlignVertical="top" style={inputStyle(theme, { minHeight: 88 })} />
            {err ? <Text style={{ color: theme.danger, fontSize: 12, marginTop: 8 }}>{err}</Text> : null}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
              <Button title="Сохранить" variant="primary" onPress={() => void save()} style={{ flex: 1 }} />
              <Button title="Отмена" variant="ghost" onPress={closeForm} />
            </View>
          </Animated.View>
        )}

        {jobs.length === 0 && !formOpen ? (
          <View style={{ paddingVertical: 26, alignItems: "center", gap: 10 }}>
            <AppIcon name="clock" size={26} color={theme.mute} />
            <Text style={{ color: theme.dim, fontSize: 13, textAlign: "center" }}>Автозадач пока нет.</Text>
            <Button title="Создать автозадачу" variant="secondary" onPress={openNew} />
          </View>
        ) : (
          jobs.map((job) => {
            const next = nextRunAt(job);
            const paused = !job.enabled;
            return (
              <View key={job.id} style={{ padding: 14, borderRadius: 14, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, marginBottom: 10 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: paused ? theme.dim : theme.text, fontSize: 14.5, fontWeight: "600" }}>{job.name}</Text>
                    <Text style={{ color: theme.mute, fontSize: 11.5, marginTop: 2 }}>{job.schedule}{job.once ? " · разово" : ""} · {paused ? "пауза" : `следующий: ${fmtTime(next)}`}</Text>
                  </View>
                  <Toggle value={job.enabled} onChange={(v) => void toggle(job, v)} theme={theme} accessibilityLabel={`Включить ${job.name}`} />
                </View>
                <Text style={{ color: theme.dim, fontSize: 12.5, marginTop: 8, lineHeight: 18 }} numberOfLines={4}>{job.prompt}</Text>
                {job.lastRunAt ? (
                  <Text style={{ color: theme.mute, fontSize: 10.5, marginTop: 8 }}>
                    последний запуск: {fmtTime(job.lastRunAt)}{job.lastResult ? ` · ${job.lastResult.slice(0, 120)}` : ""}
                  </Text>
                ) : null}
                <View style={{ flexDirection: "row", alignItems: "center", gap: 16, marginTop: 10 }}>
                  <Pressable onPress={() => void runNow(job)} disabled={paused} hitSlop={8} style={{ opacity: paused ? 0.35 : 1, flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <AppIcon name="bolt" size={14} color={theme.accentHi} />
                    <Text style={{ color: theme.accentHi, fontSize: 12 }}>Запустить</Text>
                  </Pressable>
                  <Pressable onPress={() => openEdit(job)} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <AppIcon name="edit" size={14} color={theme.text} />
                    <Text style={{ color: theme.text, fontSize: 12 }}>Изменить</Text>
                  </Pressable>
                  <Pressable onPress={() => remove(job)} hitSlop={8} style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <AppIcon name="delete" size={14} color={theme.danger} />
                    <Text style={{ color: theme.danger, fontSize: 12 }}>Удалить</Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}
