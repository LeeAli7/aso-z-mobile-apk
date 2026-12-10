/**
 * ProviderSetup — подключение провайдера за три шага, как в OpenCode.
 *
 *   1. Список: готовые провайдеры + поиск + «Свой endpoint».
 *   2. Ключ: адрес уже вписан, нужен только ключ (у локальных — не нужен).
 *   3. Модели: забираем список у провайдера, отмечаем нужные, добавляем.
 *
 * Раньше человек вбивал endpoint, потом вручную по одной добавлял модели —
 * отсюда и «мучительный ад». Здесь адрес и модели приходят сами.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { AppIcon } from "../design-system/components/AppIcon";
import { Button } from "../design-system/components/Button";
import { Input } from "../design-system/components/Input";
import { Sheet } from "../design-system/components/Sheet";
import { showToast } from "../design-system/components/Toast";
import { useApp } from "../store/AppStore";
import { fonts } from "../theme/tokens";
import {
  CatalogProvider,
  FetchedModel,
  findCatalog,
  fetchProviderModels,
} from "../core/providerCatalog";
import { addCustomModel, addCustomProvider } from "../core/providers";

export function ProviderSetup({
  visible,
  onClose,
  onDone,
}: {
  visible: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { theme } = useApp();
  const [q, setQ] = useState("");
  const [preset, setPreset] = useState<CatalogProvider | null>(null);
  const [custom, setCustom] = useState(false);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [models, setModels] = useState<FetchedModel[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const abort = useRef<AbortController | null>(null);

  const reset = () => {
    setQ("");
    setPreset(null);
    setCustom(false);
    setName("");
    setBaseUrl("");
    setApiKey("");
    setErr("");
    setModels(null);
    setPicked({});
    setBusy(false);
  };

  useEffect(() => {
    if (visible) reset();
    return () => abort.current?.abort();
  }, [visible]);

  const list = useMemo(() => findCatalog(q), [q]);

  const choose = (p: CatalogProvider | null) => {
    setErr("");
    setModels(null);
    setPicked({});
    if (!p) {
      setCustom(true);
      setPreset(null);
      setName("");
      setBaseUrl("");
      setApiKey("");
      return;
    }
    setCustom(false);
    setPreset(p);
    setName(p.name);
    setBaseUrl(p.baseUrl);
    setApiKey("");
  };

  /** Шаг 2 → 3: проверяем ключ и тянем модели. */
  const connect = async () => {
    if (!name.trim() || !baseUrl.trim()) return;
    setBusy(true);
    setErr("");
    abort.current?.abort();
    abort.current = new AbortController();
    try {
      const got = await fetchProviderModels(baseUrl.trim(), apiKey.trim() || undefined, abort.current.signal);
      if (got.length === 0) {
        setErr("Провайдер не отдал список моделей. Можно добавить их вручную после подключения.");
        setModels([]);
      } else {
        setModels(got);
        // отмечаем заготовки пресета; если их нет — первые 12
        const pre = new Set((preset?.models ?? []).map((m) => m.toLowerCase()));
        const next: Record<string, boolean> = {};
        let taken = 0;
        for (const m of got) {
          const hit = pre.size
            ? [...pre].some((p) => m.id.toLowerCase() === p || m.id.toLowerCase().includes(p))
            : taken < 12;
          next[m.id] = hit;
          if (hit) taken++;
        }
        if (!pre.size) {
          taken = 0;
          for (const m of got) {
            next[m.id] = taken < 12;
            if (next[m.id]) taken++;
          }
        }
        setPicked(next);
      }
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  /** Шаг 3 → готово: сохраняем провайдера и выбранные модели. */
  const save = async () => {
    if (!name.trim() || !baseUrl.trim()) return;
    setBusy(true);
    try {
      const p = await addCustomProvider({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || null,
        models: [],
      });
      const chosen = Object.entries(picked).filter(([, v]) => v).map(([k]) => k);
      const toAdd = chosen.length ? chosen : (preset?.models ?? []);
      for (const id of toAdd.slice(0, 60)) {
        await addCustomModel(p.id, { name: id });
      }
      showToast("ok", toAdd.length ? `${name.trim()}: ${toAdd.length} моделей` : "Провайдер добавлен");
      onDone();
      onClose();
    } catch (e: any) {
      showToast("err", String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const pickedCount = Object.values(picked).filter(Boolean).length;

  return (
    <Sheet visible={visible} onClose={onClose} title={preset || custom ? name || "Провайдер" : "Подключить провайдера"} snapPoints={["92%"]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}>
        {/* ── Шаг 1: каталог ───────────────────────────────── */}
        {!preset && !custom ? (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: theme.surface2, borderRadius: 14, paddingHorizontal: 12, height: 44 }}>
              <AppIcon name="search" size={16} color={theme.mute} />
              <TextInput
                value={q}
                onChangeText={setQ}
                placeholder="Найти провайдера"
                placeholderTextColor={theme.mute}
                style={{ flex: 1, color: theme.text, fontSize: 14, paddingVertical: 0 }}
                autoCorrect={false}
              />
              {q ? (
                <Pressable onPress={() => setQ("")} hitSlop={8}>
                  <AppIcon name="close" size={15} color={theme.mute} />
                </Pressable>
              ) : null}
            </View>

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginTop: 14, marginBottom: 6 }}>
              ПРОВАЙДЕРЫ · {list.length}
            </Text>

            {list.map((p, i) => (
              <View key={p.id}>
                {i > 0 ? <View style={{ height: 1, backgroundColor: theme.border, opacity: 0.5 }} /> : null}
                <Pressable
                  onPress={() => choose(p)}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, opacity: pressed ? 0.55 : 1 })}
                >
                  <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: theme.surface2, alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: theme.text, fontSize: 13, fontFamily: fonts.mono }}>{p.name.slice(0, 1)}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text numberOfLines={1} style={{ color: theme.text, fontSize: 14 }}>{p.name}</Text>
                      {p.local ? (
                        <Text style={{ color: theme.mute, fontSize: 9, fontFamily: fonts.mono, borderWidth: 1, borderColor: theme.border, borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1 }}>
                          ЛОКАЛЬНО
                        </Text>
                      ) : null}
                    </View>
                    <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono, marginTop: 2 }}>
                      {p.hint ?? p.env ?? p.id}
                    </Text>
                  </View>
                  <AppIcon name="chevron-right" size={13} color={theme.mute} />
                </Pressable>
              </View>
            ))}

            <Pressable onPress={() => choose(null)} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13, marginTop: 6, opacity: pressed ? 0.55 : 1 })}>
              <View style={{ width: 32, height: 32, borderRadius: 10, borderWidth: 1, borderColor: theme.border, alignItems: "center", justifyContent: "center" }}>
                <AppIcon name="plus" size={16} color={theme.dim} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: 14 }}>Свой endpoint</Text>
                <Text style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono, marginTop: 2 }}>
                  любой OpenAI-совместимый адрес
                </Text>
              </View>
            </Pressable>
          </>
        ) : null}

        {/* ── Шаг 2: ключ и адрес ──────────────────────────── */}
        {(preset || custom) && models === null ? (
          <>
            <Pressable onPress={reset} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 10 }}>
              <AppIcon name="arrow-left" size={14} color={theme.mute} />
              <Text style={{ color: theme.mute, fontSize: 11.5 }}>Все провайдеры</Text>
            </Pressable>

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginBottom: 6 }}>НАЗВАНИЕ</Text>
            <Input value={name} onChangeText={setName} placeholder="Например, OpenRouter" />

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginTop: 14, marginBottom: 6 }}>АДРЕС ЧАТА</Text>
            <Input value={baseUrl} onChangeText={setBaseUrl} placeholder="https://…/v1/chat/completions" autoCapitalize="none" />

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginTop: 14, marginBottom: 6 }}>
              КЛЮЧ{preset?.local ? " · НЕ НУЖЕН" : ""}
            </Text>
            <Input value={apiKey} onChangeText={setApiKey} placeholder={preset?.local ? "локальный сервер" : "sk-…"} autoCapitalize="none" secureTextEntry={false} />

            {preset?.keyUrl ? (
              <Pressable onPress={() => Linking.openURL(preset.keyUrl!).catch(() => {})} style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 8 }}>
                <AppIcon name="link" size={12} color={theme.accentHi} />
                <Text style={{ color: theme.accentHi, fontSize: 11.5 }}>Взять ключ у {preset.name}</Text>
              </Pressable>
            ) : null}

            {err ? (
              <Text style={{ color: theme.danger, fontSize: 11.5, marginTop: 12, lineHeight: 16 }}>{err}</Text>
            ) : null}

            <Button title={busy ? "Проверяю…" : "Подключить"} onPress={connect} disabled={busy || !name.trim() || !baseUrl.trim()} fullWidth style={{ marginTop: 18 }} />
            {busy ? <ActivityIndicator color={theme.mute} style={{ marginTop: 10 }} /> : null}
          </>
        ) : null}

        {/* ── Шаг 3: модели ────────────────────────────────── */}
        {(preset || custom) && models !== null ? (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1 }}>
                МОДЕЛИ · ВЫБРАНО {pickedCount}
              </Text>
              <Pressable
                onPress={() => {
                  const all = pickedCount !== models.length;
                  const next: Record<string, boolean> = {};
                  for (const m of models) next[m.id] = all;
                  setPicked(next);
                }}
                hitSlop={8}
              >
                <Text style={{ color: theme.accentHi, fontSize: 11.5 }}>{pickedCount === models.length ? "Снять все" : "Выбрать все"}</Text>
              </Pressable>
            </View>

            {models.length === 0 ? (
              <Text style={{ color: theme.dim, fontSize: 12, lineHeight: 18 }}>
                Список не пришёл. Подключись — потом добавь модели вручную в карточке провайдера.
              </Text>
            ) : (
              models.map((m) => {
                const on = !!picked[m.id];
                return (
                  <Pressable
                    key={m.id}
                    onPress={() => setPicked((prev) => ({ ...prev, [m.id]: !prev[m.id] }))}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7, opacity: pressed ? 0.6 : 1 })}
                  >
                    <View
                      style={{
                        width: 20, height: 20, borderRadius: 6,
                        borderWidth: 1, borderColor: on ? theme.text : theme.border,
                        backgroundColor: on ? theme.text : "transparent",
                        alignItems: "center", justifyContent: "center",
                      }}
                    >
                      {on ? <AppIcon name="check" size={12} color={theme.bg} /> : null}
                    </View>
                    <Text numberOfLines={1} style={{ color: theme.text, fontSize: 13, fontFamily: fonts.mono, flex: 1 }}>
                      {m.id}
                    </Text>
                  </Pressable>
                );
              })
            )}

            {err ? <Text style={{ color: theme.danger, fontSize: 11.5, marginTop: 10 }}>{err}</Text> : null}

            <Button
              title={busy ? "Сохраняю…" : pickedCount ? `Добавить ${pickedCount}` : "Добавить без моделей"}
              onPress={save}
              disabled={busy}
              fullWidth
              style={{ marginTop: 18 }}
            />
            <Pressable onPress={() => setModels(null)} style={{ marginTop: 10, alignSelf: "center" }}>
              <Text style={{ color: theme.mute, fontSize: 11.5 }}>Назад к ключу</Text>
            </Pressable>
          </>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
