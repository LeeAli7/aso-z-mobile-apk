/**
 * Провайдеры — корень-список из 3 отделов-подокон.
 *
 * Отделы: Системные модели / Свои провайдеры / Свои модели.
 * Корень — только список, внутри — существующие контролы (логика 1:1).
 *
 * Логика как у ТГ-бота Aso: ПРОВАЙДЕР = контейнер со списком моделей.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Alert, FlatList, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";
import { useIsTablet } from "../layout/useIsTablet";
import { fonts } from "../theme/tokens";
import { IconButton } from "../design-system/components/IconButton";
import { Button } from "../design-system/components/Button";
import { Input } from "../design-system/components/Input";
import { Sheet } from "../design-system/components/Sheet";
import { showToast } from "../design-system/components/Toast";
import { DeptRow, DeptDivider, DeptDef } from "../components/Dept";
import { ProviderSetup } from "../components/ProviderSetup";
import { invalidateProviderMeta, parseManualContextText } from "../core/modelMeta";
import {
  CustomProvider,
  CustomModel,
  addCustomModel,
  addCustomProvider,
  deleteCustomModel,
  deleteCustomProvider,
  listCustomProviders,
  providersToModels,
  testProvider,
  updateCustomModel,
  updateCustomProvider,
} from "../core/providers";

export function ProvidersScreen({ navigation }: { navigation: any }) {
  const { state, theme, dispatch, t } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();

  type DeptKey = "sysmodels" | "myproviders" | "mymodels";
  const [dept, setDept] = useState<DeptKey | null>(null);

  const [customs, setCustoms] = useState<CustomProvider[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null); // раскрытый провайдер
  const [providerForm, setProviderForm] = useState(false);
  const [setup, setSetup] = useState(false);
  const [editProvider, setEditProvider] = useState<CustomProvider | null>(null);
  const [modelForm, setModelForm] = useState<{ provider: CustomProvider; model?: CustomModel } | null>(null);

  const refresh = useCallback(async () => {
    const list = await listCustomProviders();
    setCustoms(list);
    dispatch({ type: "SET_CUSTOM_MODELS", models: providersToModels(list) });
  }, [dispatch]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const toggleExpand = (id: string) => setExpanded((prev) => (prev === id ? null : id));

  const removeProvider = useCallback(
    (p: CustomProvider) => {
      Alert.alert("Удалить провайдера?", "Модели этого провайдера тоже пропадут. Настройки ключей будут стёрты.", [
        { text: "Отмена", style: "cancel" },
        {
          text: "Удалить",
          style: "destructive",
          onPress: async () => {
            await deleteCustomProvider(p.id);
            showToast("ok", "Провайдер удалён");
            refresh();
          },
        },
      ]);
    },
    [refresh],
  );

  const removeModel = useCallback(
    (p: CustomProvider, m: CustomModel) => {
      Alert.alert("Удалить модель?", `${m.name} исчезнет из списка выбора.`, [
        { text: "Отмена", style: "cancel" },
        {
          text: "Удалить",
          style: "destructive",
          onPress: async () => {
            await deleteCustomModel(p.id, m.id);
            showToast("ok", "Модель удалена");
            refresh();
          },
        },
      ]);
    },
    [refresh],
  );

  const myModelsCount = customs.reduce((a, p) => a + (p.models?.length ?? 0), 0);
  const depts: (DeptDef & { key: DeptKey })[] = [
    { key: "sysmodels", title: t("dept_sysmodels"), sub: `${state.models.length}`, icon: "bolt" },
    { key: "myproviders", title: t("dept_myproviders"), sub: `${customs.length}`, icon: "link" },
    { key: "mymodels", title: t("dept_mymodels"), sub: `${myModelsCount}`, icon: "model" },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingBottom: 8, paddingTop: insets.top + 4 }}>
        {(!isTablet || !!dept) && (
          <IconButton name="arrow-left" onPress={() => (dept ? setDept(null) : navigation.goBack())} accessibilityLabel="Назад" />
        )}
        <Text style={{ color: theme.text, fontSize: 16, fontWeight: "700" }}>Провайдеры и модели</Text>
      </View>

      {/* корень — только список отделов */}
      {dept === null && (
        <View style={{ padding: 16 }}>
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            {depts.map((d, i) => (
              <View key={d.key}>
                {i > 0 && <DeptDivider theme={theme} />}
                <DeptRow dept={d} theme={theme} onPress={() => setDept(d.key)} />
              </View>
            ))}
          </View>
        </View>
      )}

      {dept === "sysmodels" && (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 100 }}>
          <SystemProvider state={state} theme={theme} />
        </ScrollView>
      )}

      {/* Свои модели — плоский список всех моделей всех провайдеров (а не дубль экрана провайдеров) */}
      {dept === "mymodels" && (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 100 }}>
          <Text style={{ color: theme.mute, fontSize: 10, letterSpacing: 1.2, textTransform: "uppercase", marginBottom: 8 }}>
            {t("dept_mymodels")} ({myModelsCount})
          </Text>
          {myModelsCount === 0 ? (
            <Text style={{ color: theme.dim, fontSize: 12.5, textAlign: "center", marginTop: 14, lineHeight: 19 }}>
              Своих моделей нет. Они добавляются внутри провайдера в отделе «{t("dept_myproviders")}».
            </Text>
          ) : (
            customs.flatMap((p) =>
              (p.models ?? []).map((m) => (
                <Pressable
                  key={p.id + m.id}
                  // тап по строке больше не удаляет модель: удаление — только долгим нажатием
                  onLongPress={() => removeModel(p, m)}
                  delayLongPress={450}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    minHeight: 46,
                    paddingHorizontal: 4,
                    borderRadius: 12,
                    backgroundColor: pressed ? theme.surface2 : "transparent",
                  })}
                  accessibilityLabel={`Удалить модель ${m.name}`}
                >
                  <AppIcon name="model" size={17} color={theme.text} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={{ color: theme.text, fontSize: 14 }}>{m.name}</Text>
                    <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono }}>{p.name}</Text>
                  </View>
                  <AppIcon name="delete" size={16} color={theme.danger} />
                </Pressable>
              )),
            )
          )}
        </ScrollView>
      )}

      {dept !== null && dept !== "sysmodels" && dept !== "mymodels" && (
      <FlatList
        data={customs}
        keyExtractor={(p) => p.id}
        contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
        ListHeaderComponent={
          <Text style={{ color: theme.mute, fontSize: 10, letterSpacing: 1.2, textTransform: "uppercase", marginBottom: 6 }}>
            {t("dept_myproviders")} ({customs.length})
          </Text>
        }
        ListEmptyComponent={
          <Text style={{ color: theme.dim, fontSize: 12.5, textAlign: "center", marginTop: 14, lineHeight: 19 }}>
            Пока нет своих провайдеров. Добавь endpoint с API-ключом, затем добавь к нему модели.
          </Text>
        }
        renderItem={({ item }) => {
          const open = expanded === item.id;
          return (
            <View style={{ marginBottom: 8 }}>
              {/* карточка провайдера */}
              <Pressable
                onPress={() => toggleExpand(item.id)}
                style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: open ? theme.accent : theme.border, backgroundColor: theme.surface }}
              >
                <AppIcon name={open ? "chevron-down" : "chevron-right"} size={18} color={theme.accentHi} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "600" }}>{item.name}</Text>
                  <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10, fontFamily: fonts.mono }}>{item.baseUrl}</Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Pressable hitSlop={10} onPress={() => { setEditProvider(item); setProviderForm(true); }} accessibilityLabel="Редактировать провайдера">
                    <AppIcon name="edit" size={17} color={theme.accentHi} />
                  </Pressable>
                  <Pressable hitSlop={10} onPress={() => removeProvider(item)} accessibilityLabel="Удалить провайдера">
                    <AppIcon name="delete" size={18} color={theme.danger} />
                  </Pressable>
                </View>
              </Pressable>

              {/* модели провайдера */}
              {open && (
                <View style={{ marginTop: 4, paddingLeft: 12 }}>
                  {item.models.length === 0 && (
                    <Text style={{ color: theme.dim, fontSize: 11.5, paddingVertical: 6 }}>
                      Моделей пока нет. Добавь первую — она появится в чате.
                    </Text>
                  )}
                  {item.models.map((m) => (
                    <View key={m.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 9, borderRadius: 9, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface2, marginTop: 5 }}>
                      <AppIcon name="model" size={15} color={theme.accentHi} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: "600" }}>{m.name}</Text>
                        <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono }}>
                          temp {m.temperature ?? 0.7}{m.systemPrompt ? " · prompt" : ""}
                        </Text>
                      </View>
                      <Pressable hitSlop={10} onPress={() => setModelForm({ provider: item, model: m })} accessibilityLabel="Редактировать модель">
                        <AppIcon name="edit" size={16} color={theme.accentHi} />
                      </Pressable>
                      <Pressable hitSlop={10} onPress={() => removeModel(item, m)} accessibilityLabel="Удалить модель">
                        <AppIcon name="delete" size={17} color={theme.danger} />
                      </Pressable>
                    </View>
                  ))}
                  <Button title="＋ Добавить модель" variant="secondary" onPress={() => setModelForm({ provider: item })} style={{ marginTop: 7 }} />
                </View>
              )}
            </View>
          );
        }}
      />
      )}

      {dept === "myproviders" && (
        <View style={{ position: "absolute", bottom: insets.bottom + 16, left: 16, right: 16 }}>
          <Button title="＋ Подключить провайдера" onPress={() => setSetup(true)} fullWidth />
        </View>
      )}

      {/* каталог провайдеров: адрес и модели приходят из пресета */}
      <ProviderSetup visible={setup} onClose={() => setSetup(false)} onDone={refresh} />

      {/* форма провайдера (добавить/редактировать) */}
      <ProviderForm
        visible={providerForm}
        initial={editProvider}
        onClose={() => setProviderForm(false)}
        onSaved={() => { setProviderForm(false); refresh(); }}
        onChanged={refresh}
      />

      {/* форма модели (добавить/редактировать) */}
      {modelForm && (
        <ModelForm
          provider={modelForm.provider}
          initial={modelForm.model}
          onClose={() => setModelForm(null)}
          onSaved={() => { setModelForm(null); refresh(); }}
        />
      )}
    </View>
  );
}

/* ── Форма провайдера (имя / endpoint / ключ) ── */

function ProviderForm({ visible, initial, onClose, onSaved, onChanged }: { visible: boolean; initial: CustomProvider | null; onClose: () => void; onSaved: () => void; onChanged: () => void }) {
  const { theme } = useApp();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  // Расширенные настройки: ручное окно контекста (приоритет над паспортом и пробой).
  const [advanced, setAdvanced] = useState(false);
  const [manualCtx, setManualCtx] = useState("");

  useEffect(() => {
    if (visible) {
      setName(initial?.name ?? "");
      setBaseUrl(initial?.baseUrl ?? "");
      setApiKey(initial?.apiKey ?? "");
      setManualCtx(initial?.contextWindow ? String(initial.contextWindow) : "");
      setAdvanced(false);
    }
  }, [visible, initial]);

  const manualParsed = parseManualContextText(manualCtx);
  const manualInvalid = manualParsed === null;
  const manualValue = manualParsed ?? undefined;
  const valid = !!name.trim() && !!baseUrl.trim() && !manualInvalid;

  const resetManual = async () => {
    setManualCtx("");
    if (!initial) return;
    try {
      await updateCustomProvider(initial.id, { contextWindow: undefined });
      await invalidateProviderMeta(initial.id, baseUrl.trim() || initial.baseUrl, initial.models);
      showToast("ok", "Контекст сброшен — паспорт перепроверим заново");
      onChanged();
    } catch (e: any) {
      showToast("err", String(e?.message || e));
    }
  };

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    try {
      if (initial) {
        await updateCustomProvider(initial.id, { name: name.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() || null, contextWindow: manualValue });
        if ((initial.contextWindow ?? undefined) !== manualValue) {
          await invalidateProviderMeta(initial.id, baseUrl.trim(), initial.models);
        }
        showToast("ok", "Провайдер обновлён");
      } else {
        await addCustomProvider({ name: name.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() || null, contextWindow: manualValue, models: [] });
        showToast("ok", "Провайдер добавлен");
      }
      onSaved();
    } catch (e: any) {
      showToast("err", String(e?.message || e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={initial ? "Редактировать провайдера" : "Новый провайдер"} snapPoints={["55%"]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, paddingBottom: 20 }}>
        <Input label="Название" placeholder="Мой сервер" value={name} onChangeText={setName} autoCapitalize="none" />
        <Input
          label="Endpoint (полный URL)"
          placeholder="https://api.example.com/v1"
          helper="Можно без /chat/completions — приложение добавит само"
          value={baseUrl}
          onChangeText={setBaseUrl}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Input label="API-ключ (необязательно)" placeholder="sk-…" value={apiKey} onChangeText={setApiKey} autoCapitalize="none" secureTextEntry />
        <Pressable
          onPress={() => setAdvanced((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel="Расширенные настройки"
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 40, paddingHorizontal: 2 }}
        >
          <Text style={{ color: theme.dim, fontSize: 12.5 }}>Расширенные настройки</Text>
          <AppIcon name={advanced ? "chevron-down" : "chevron-right"} size={16} color={theme.mute} />
        </Pressable>
        {advanced && (
          <View style={{ gap: 8, padding: 11, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
            <Input
              label="Контекст вручную (токенов)"
              placeholder="например 200K или 200000"
              helper="Приоритет над паспортом и пробой. Пусто — авто."
              value={manualCtx}
              onChangeText={setManualCtx}
              autoCapitalize="none"
              autoCorrect={false}
              error={manualInvalid ? "От 2048 до 10 000 000 токенов (можно 200K / 1M)" : undefined}
            />
            <Button title="Сбросить" variant="ghost" onPress={resetManual} disabled={!initial} />
          </View>
        )}
        <Text style={{ color: theme.dim, fontSize: 11, lineHeight: 16 }}>
          После сохранения добавь к провайдеру модели — каждая появится в чате.
        </Text>
        <Button title={saving ? "Сохраняю…" : "Сохранить"} onPress={save} disabled={!valid || saving} fullWidth />
      </ScrollView>
    </Sheet>
  );
}

/* ── Форма модели (имя / температура / system prompt) ── */

function ModelForm({ provider, initial, onClose, onSaved }: { provider: CustomProvider; initial?: CustomModel; onClose: () => void; onSaved: () => void }) {
  const { theme } = useApp();
  const [name, setName] = useState("");
  const [temperature, setTemperature] = useState("0.7");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [testing, setTesting] = useState(false);
  const [testRes, setTestRes] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (initial) {
      setName(initial.name ?? "");
      setTemperature(String(initial.temperature ?? 0.7));
      setSystemPrompt(initial.systemPrompt ?? "");
    }
  }, [initial]);

  const valid = name.trim();

  const runTest = async () => {
    if (!provider.baseUrl.trim() || !name.trim()) { showToast("err", "Заполни URL провайдера и имя модели"); return; }
    setTesting(true);
    setTestRes(null);
    const res = await testProvider({ baseUrl: provider.baseUrl, apiKey: provider.apiKey, model: name.trim() });
    setTestRes(res);
    setTesting(false);
    if (res.ok) showToast("ok", "Модель отвечает");
    else showToast("err", res.message);
  };

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    try {
      const patch = {
        name: name.trim(),
        temperature: Math.min(2, Math.max(0, parseFloat(temperature) || 0.7)),
        systemPrompt: systemPrompt.trim() || undefined,
      };
      if (initial) {
        await updateCustomModel(provider.id, initial.id, patch);
        showToast("ok", "Модель обновлена");
      } else {
        await addCustomModel(provider.id, patch);
        showToast("ok", "Модель добавлена");
      }
      onSaved();
    } catch (e: any) {
      showToast("err", String(e?.message || e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible onClose={onClose} title={initial ? "Редактировать модель" : "Новая модель"} snapPoints={["70%"]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, paddingBottom: 20 }}>
        <Text style={{ color: theme.dim, fontSize: 11 }}>
          Провайдер: {provider.name} · {provider.baseUrl}
        </Text>
        <Input label="Имя модели в запросе" placeholder="gpt-4o-mini" value={name} onChangeText={setName} autoCapitalize="none" />
        <Input label="Температура (0–2)" value={temperature} onChangeText={setTemperature} keyboardType="decimal-pad" />
        <Input label="System prompt (необязательно)" placeholder="Ты — ассистент…" value={systemPrompt} onChangeText={setSystemPrompt} multiline style={{ minHeight: 70 }} />

        {testRes && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <AppIcon name={testRes.ok ? "check-circle" : "close"} size={14} color={testRes.ok ? theme.ok : theme.danger} />
          <Text style={{ color: testRes.ok ? theme.ok : theme.danger, fontSize: 12 }}>
            {testRes.message}
          </Text>
          </View>
        )}

        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button title={testing ? "Проверяю…" : "Проверить"} variant="secondary" onPress={runTest} disabled={testing} fullWidth />
          </View>
          <View style={{ flex: 1 }}>
            <Button title={saving ? "Сохраняю…" : "Сохранить"} onPress={save} disabled={!valid || saving} fullWidth />
          </View>
        </View>
      </ScrollView>
    </Sheet>
  );
}

/* ── Системный провайдер AsoAI (все системные модели в одном контейнере) ── */

function SystemProvider({ state, theme }: { state: any; theme: any }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ marginBottom: 8 }}>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: open ? theme.accent : theme.border, backgroundColor: theme.surface }}
      >
        <AppIcon name={open ? "chevron-down" : "chevron-right"} size={18} color={theme.accentHi} />
        <AppIcon name="link" size={17} color={theme.accentHi} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "600" }}>AsoAI</Text>
          <Text style={{ color: theme.mute, fontSize: 10, fontFamily: fonts.mono }}>системные модели · {state.models.length}</Text>
        </View>
      </Pressable>
      {open && (
        <View style={{ marginTop: 4, paddingLeft: 12 }}>
          {state.models.map((m: any) => (
            <View key={m.modelName} style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 9, borderRadius: 9, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface2, marginTop: 5 }}>
              <AppIcon name="model" size={15} color={theme.accentHi} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: "600" }}>{m.displayName}</Text>
                <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono }}>
                  {m.tier.toUpperCase()}{m.caps?.includes("V") ? " · vision" : ""}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
