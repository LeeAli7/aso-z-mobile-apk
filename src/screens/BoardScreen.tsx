/**
 * Доска — один экран с двумя вкладками: «Задачи» (todo агента) и «Канбан».
 *
 * Задачи и канбан живут в своих движках (core/todo.ts, core/kanban.ts),
 * экран только показывает и меняет их состояние. Переключение вкладок
 * анимировано: подложка едет пружиной-доводкой, содержимое проявляется.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";
import { useIsTablet } from "../layout/useIsTablet";
import { Button } from "../design-system/components/Button";
import { confirmDangerous } from "../core/confirm";
import { clearTodos, loadTodos, runTodoOps, TodoItem, TodoStatus } from "../core/todo";
import { assignTask, completeTask, createTask, deleteTask, listTasks, setTaskStatus, unblockTask } from "../core/kanban";

type Tab = "tasks" | "kanban";
type Col = "todo" | "doing" | "done";
interface Kb { id: string; title: string; assignee: string; col: Col; blocked: boolean }

const NEXT: Record<Col, Col> = { todo: "doing", doing: "done", done: "todo" };
const TODO_FLOW: TodoStatus[] = ["pending", "in_progress", "completed", "cancelled"];
const TODO_LABEL: Record<TodoStatus, string> = {
  pending: "ожидает",
  in_progress: "в работе",
  completed: "готово",
  cancelled: "отменено",
};
const TODO_ICON: Record<TodoStatus, "circle" | "refresh" | "check-circle" | "close"> = {
  pending: "circle",
  in_progress: "refresh",
  completed: "check-circle",
  cancelled: "close",
};

async function readKb(): Promise<Kb[]> {
  const list = await listTasks();
  return list
    .filter((x) => x.status !== "archived")
    .map((x) => ({
      id: x.id,
      title: x.title,
      assignee: x.assignee ?? "",
      col: x.status === "done" ? "done" : x.status === "doing" || x.status === "blocked" ? "doing" : "todo",
      blocked: x.status === "blocked",
    }));
}

function inputStyle(theme: any) {
  return {
    borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    backgroundColor: theme.surface2, color: theme.text, fontSize: 13,
    paddingHorizontal: 12, paddingVertical: 9,
  };
}

export function BoardScreen({ navigation }: { navigation: any }) {
  const { theme, t } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();
  const [tab, setTab] = useState<Tab>("tasks");

  // ── Задачи ──
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [todoDraft, setTodoDraft] = useState("");

  // ── Канбан ──
  const [kb, setKb] = useState<Kb[]>([]);
  const [draft, setDraft] = useState({ title: "", assignee: "" });

  const reloadTodos = useCallback(async () => setTodos(await loadTodos()), []);
  const reloadKb = useCallback(async () => setKb(await readKb()), []);

  const refresh = useCallback(async () => {
    await Promise.all([reloadTodos(), reloadKb()]);
  }, [reloadTodos, reloadKb]);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  useEffect(() => { void refresh(); }, [refresh]);

  // ── Анимация вкладок ──
  const tabProg = useSharedValue(0);
  const [trackW, setTrackW] = useState(0);
  useEffect(() => {
    tabProg.value = withTiming(tab === "kanban" ? 1 : 0, { duration: 220, easing: Easing.out(Easing.cubic) });
  }, [tab, tabProg]);
  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tabProg.value * Math.max(0, (trackW - 8) / 2) }],
  }));

  const addTodo = useCallback(async () => {
    const content = todoDraft.trim();
    if (!content) return;
    await runTodoOps([{ action: "add", content }]);
    setTodoDraft("");
    await reloadTodos();
  }, [todoDraft, reloadTodos]);

  const cycleTodo = useCallback(async (item: TodoItem) => {
    const next = TODO_FLOW[(TODO_FLOW.indexOf(item.status) + 1) % TODO_FLOW.length];
    await runTodoOps([{ action: "update", id: item.id, status: next }]);
    await reloadTodos();
  }, [reloadTodos]);

  const removeTodo = useCallback((item: TodoItem) => {
    confirmDangerous("Удалить задачу?", item.content, async () => {
      await runTodoOps([{ action: "remove", id: item.id }]);
      await reloadTodos();
    });
  }, [reloadTodos]);

  const clearAllTodos = useCallback(() => {
    if (!todos.length) return;
    confirmDangerous("Очистить все задачи?", `Будет удалено: ${todos.length}`, async () => {
      await clearTodos();
      await reloadTodos();
    }, "Очистить");
  }, [todos.length, reloadTodos]);

  const addKb = useCallback(async () => {
    const title = draft.title.trim();
    if (!title) return;
    const task = await createTask(title);
    const who = draft.assignee.trim();
    if (who) await assignTask(task.id, who);
    setDraft({ title: "", assignee: "" });
    await reloadKb();
  }, [draft, reloadKb]);

  const forwardKb = useCallback(async (id: string) => {
    const cur = kb.find((x) => x.id === id)?.col ?? "todo";
    const nx = NEXT[cur];
    if (nx === "done") await completeTask(id);
    else await setTaskStatus(id, nx);
    await reloadKb();
  }, [kb, reloadKb]);

  const removeKb = useCallback(async (id: string) => {
    await deleteTask(id);
    await reloadKb();
  }, [reloadKb]);

  const cols: { key: Col; label: string }[] = [
    { key: "todo", label: "TODO" },
    { key: "doing", label: "DOING" },
    { key: "done", label: "DONE" },
  ];
  const input = inputStyle(theme);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 10, flexDirection: "row", alignItems: "center" }}>
        {!isTablet && (
          <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={{ marginRight: 10 }} accessibilityLabel={t("back")}>
            <AppIcon name="arrow-left" size={22} color={theme.text} />
          </Pressable>
        )}
        <View>
          <Text style={{ color: theme.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 }}>Доска</Text>
        </View>
      </View>

      {/* Вкладки: одна общая подложка едет за активной вкладкой. */}
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <View
          onLayout={(e) => setTrackW(e.nativeEvent.layout.width)}
          style={{ flexDirection: "row", padding: 4, borderRadius: 14, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface2 }}
        >
          {trackW > 0 && (
            <Animated.View
              pointerEvents="none"
              style={[
                { position: "absolute", top: 4, left: 4, bottom: 4, borderRadius: 10, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
                { width: (trackW - 8) / 2 },
                pillStyle,
              ]}
            />
          )}
          {([
            { key: "tasks" as Tab, label: "Задачи" },
            { key: "kanban" as Tab, label: "Канбан" },
          ]).map((x) => (
            <Pressable
              key={x.key}
              onPress={() => setTab(x.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === x.key }}
              style={{ flex: 1, paddingVertical: 9, alignItems: "center", justifyContent: "center", zIndex: 1 }}
            >
              <Text style={{ color: tab === x.key ? theme.text : theme.dim, fontSize: 13, fontWeight: tab === x.key ? "600" : "400" }}>
                {x.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <Animated.View key={tab} entering={FadeIn.duration(160)} style={{ flex: 1 }}>
        {tab === "tasks" ? (
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
            {todos.length === 0 ? (
              <Text style={{ color: theme.dim, fontSize: 12.5, marginBottom: 10 }}>Задач нет.</Text>
            ) : (
              todos.map((item) => {
                const color = item.status === "completed" ? theme.ok : item.status === "in_progress" ? theme.accentHi : item.status === "cancelled" ? theme.mute : theme.dim;
                const closed = item.status === "completed" || item.status === "cancelled";
                return (
                  <View
                    key={item.id}
                    style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, marginBottom: 6 }}
                  >
                    <Pressable
                      onPress={() => void cycleTodo(item)}
                      hitSlop={8}
                      accessibilityLabel={`Статус: ${TODO_LABEL[item.status]}. Сменить`}
                      style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}
                    >
                      <AppIcon name={TODO_ICON[item.status]} size={17} color={color} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: closed ? theme.dim : theme.text, fontSize: 13, textDecorationLine: closed ? "line-through" : "none" }}>
                          {item.content}
                        </Text>
                        <Text style={{ color, fontSize: 10.5, marginTop: 2 }}>{TODO_LABEL[item.status]}</Text>
                      </View>
                    </Pressable>
                    <Pressable onPress={() => removeTodo(item)} hitSlop={8} style={{ padding: 4 }} accessibilityLabel="Удалить задачу">
                      <AppIcon name="delete" size={14} color={theme.danger} />
                    </Pressable>
                  </View>
                );
              })
            )}

            {todos.length > 0 && (
              <Pressable onPress={clearAllTodos} hitSlop={8} style={{ alignSelf: "flex-start", paddingVertical: 8 }}>
                <Text style={{ color: theme.danger, fontSize: 12 }}>Очистить все задачи</Text>
              </Pressable>
            )}

            <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 10 }} />
            <TextInput
              value={todoDraft}
              onChangeText={setTodoDraft}
              placeholder="Новая задача…"
              placeholderTextColor={theme.mute}
              onSubmitEditing={addTodo}
              style={input}
            />
            <View style={{ height: 8 }} />
            <Button title={t("create")} variant="primary" onPress={addTodo} disabled={!todoDraft.trim()} />
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
            {kb.length === 0 ? (
              <Text style={{ color: theme.dim, fontSize: 12.5, marginBottom: 10 }}>{t("kb_empty")}</Text>
            ) : null}
            {cols.map((c) => (
              <View key={c.key} style={{ marginBottom: 12 }}>
                <Text style={{ color: theme.mute, fontSize: 10, letterSpacing: 1.2, marginBottom: 6 }}>
                  {c.label} · {kb.filter((x) => x.col === c.key).length}
                </Text>
                {kb.filter((x) => x.col === c.key).map((x) => (
                  <Pressable
                    key={x.id}
                    onPress={() => void forwardKb(x.id)}
                    android_ripple={{ color: theme.ripple }}
                    style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, marginBottom: 6 }}
                  >
                    <AppIcon
                      name={x.col === "done" ? "check-circle" : x.col === "doing" ? "refresh" : "circle"}
                      size={17}
                      color={x.blocked ? theme.danger : x.col === "done" ? theme.ok : theme.dim}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontSize: 13, textDecorationLine: x.col === "done" ? "line-through" : "none", opacity: x.col === "done" ? 0.55 : 1 }}>
                        {x.title}
                      </Text>
                      {x.assignee ? <Text style={{ color: theme.mute, fontSize: 10.5, marginTop: 1 }}>{x.assignee}</Text> : null}
                    </View>
                    {x.blocked ? (
                      <Pressable
                        onPress={async () => {
                          await unblockTask(x.id);
                          await reloadKb();
                        }}
                        hitSlop={8}
                        style={{ padding: 4 }}
                        accessibilityLabel="Разблокировать задачу"
                      >
                        <AppIcon name="check-circle" size={14} color={theme.text} />
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => confirmDangerous("Удалить задачу?", x.title, () => removeKb(x.id))}
                      hitSlop={8}
                      style={{ padding: 4 }}
                      accessibilityLabel="Удалить задачу"
                    >
                      <AppIcon name="close" size={14} color={theme.danger} />
                    </Pressable>
                  </Pressable>
                ))}
              </View>
            ))}
            <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 8 }} />
            <TextInput value={draft.title} onChangeText={(v) => setDraft({ ...draft, title: v })} placeholder={t("kb_add_ph")} placeholderTextColor={theme.mute} style={input} onSubmitEditing={addKb} />
            <View style={{ height: 6 }} />
            <TextInput value={draft.assignee} onChangeText={(v) => setDraft({ ...draft, assignee: v })} placeholder={t("kb_assignee_ph")} placeholderTextColor={theme.mute} autoCapitalize="none" style={input} onSubmitEditing={addKb} />
            <View style={{ height: 8 }} />
            <Button title={t("create")} variant="primary" onPress={addKb} disabled={!draft.title.trim()} />
          </ScrollView>
        )}
      </Animated.View>
    </View>
  );
}
