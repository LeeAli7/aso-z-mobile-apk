/**
 * ProviderSetup — подключение провайдера как в OpenCode.
 *
 * Выбрал провайдера → ввёл только ключ → готово. Ни адреса, ни названия,
 * ни поштучного добавления моделей: адрес и модели уже известны.
 * Локальным (Ollama, LM Studio, vLLM) ключ не нужен вовсе.
 *
 * «Свой endpoint» — единственный путь, где спрашиваем адрес: для всего,
 * чего нет в каталоге.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { AppIcon } from "../design-system/components/AppIcon";
import { Button } from "../design-system/components/Button";
import { Input } from "../design-system/components/Input";
import { Sheet } from "../design-system/components/Sheet";
import { showToast } from "../design-system/components/Toast";
import { ProviderLogo } from "./ProviderLogo";
import { useApp } from "../store/AppStore";
import { fonts } from "../theme/tokens";
import { CatalogProvider, findCatalog, fetchProviderModels } from "../core/providerCatalog";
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
  const abort = useRef<AbortController | null>(null);

  const reset = () => {
    setQ("");
    setPreset(null);
    setCustom(false);
    setName("");
    setBaseUrl("");
    setApiKey("");
    setErr("");
    setBusy(false);
  };

  useEffect(() => {
    if (visible) reset();
    return () => abort.current?.abort();
  }, [visible]);

  const list = useMemo(() => findCatalog(q), [q]);

  const choose = (p: CatalogProvider | null) => {
    setErr("");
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

  /** Забираем модели и сохраняем. Ошибка сети не должна ломать подключение. */
  const save = async () => {
    const providerName = (custom ? name : preset?.name ?? "").trim();
    const url = (custom ? baseUrl : preset?.baseUrl ?? "").trim();
    if (!providerName || !url) return;
    setBusy(true);
    setErr("");
    abort.current?.abort();
    abort.current = new AbortController();

    let models: string[] = [];
    let note = "";
    try {
      const got = await fetchProviderModels(url, apiKey.trim() || undefined, abort.current.signal);
      if (got.length) {
        const wants = (preset?.models ?? []).map((m) => m.toLowerCase());
        const hit = wants.length
          ? got.filter((m) => wants.some((w) => m.id.toLowerCase() === w || m.id.toLowerCase().includes(w)))
          : [];
        const take = (hit.length ? hit : got).slice(0, 24).map((m) => m.id);
        models = take;
        note = `${providerName}: ${take.length} моделей`;
      }
    } catch (e: any) {
      const fallback = preset?.models ?? [];
      models = fallback;
      note = fallback.length
        ? `${providerName}: список не пришёл, добавил заготовки`
        : `${providerName}: подключён, модели добавь вручную`;
      if (custom) {
        setErr(`Список моделей не пришёл: ${String(e?.message ?? e)}`);
      }
    }

    try {
      const p = await addCustomProvider({
        name: providerName,
        baseUrl: url,
        apiKey: apiKey.trim() || null,
        models: [],
      });
      for (const id of models) await addCustomModel(p.id, { name: id });
      showToast("ok", note || `${providerName} подключён`);
      onDone();
      onClose();
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const isLocal = !!preset?.local;
  const canSave = custom
    ? !!name.trim() && !!baseUrl.trim()
    : isLocal || !!apiKey.trim();

  return (
    <Sheet visible={visible} onClose={onClose} title={preset || custom ? "" : "Подключить провайдера"} snapPoints={["92%"]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 30 }}>
        {/* ── Шаг 1: каталог с настоящими логотипами ─────────── */}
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

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginTop: 14, marginBottom: 4 }}>
              ПРОВАЙДЕРЫ · {list.length}
            </Text>

            {list.map((p, i) => (
              <View key={p.id}>
                {i > 0 ? <View style={{ height: 1, backgroundColor: theme.border, opacity: 0.45 }} /> : null}
                <Pressable
                  onPress={() => choose(p)}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 13, paddingVertical: 11, opacity: pressed ? 0.55 : 1 })}
                >
                  <View style={{ width: 34, height: 34, borderRadius: 11, backgroundColor: theme.surface2, alignItems: "center", justifyContent: "center" }}>
                    <ProviderLogo id={p.id} size={19} color={theme.text} />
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

            <Pressable onPress={() => choose(null)} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 13, paddingVertical: 13, marginTop: 6, opacity: pressed ? 0.55 : 1 })}>
              <View style={{ width: 34, height: 34, borderRadius: 11, borderWidth: 1, borderColor: theme.border, alignItems: "center", justifyContent: "center" }}>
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

        {/* ── Шаг 2а: пресет — только ключ ───────────────────── */}
        {preset ? (
          <>
            <Pressable onPress={reset} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 12 }}>
              <AppIcon name="arrow-left" size={14} color={theme.mute} />
              <Text style={{ color: theme.mute, fontSize: 11.5 }}>Все провайдеры</Text>
            </Pressable>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 13, marginBottom: 18 }}>
              <View style={{ width: 46, height: 46, borderRadius: 14, backgroundColor: theme.surface2, alignItems: "center", justifyContent: "center" }}>
                <ProviderLogo id={preset.id} size={26} color={theme.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: 16 }}>{preset.name}</Text>
                <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10, fontFamily: fonts.mono, marginTop: 2 }}>
                  {preset.baseUrl.replace(/^https?:\/\//, "")}
                </Text>
              </View>
            </View>

            {isLocal ? (
              <Text style={{ color: theme.dim, fontSize: 12.5, lineHeight: 18 }}>
                Ключ не нужен. Запусти сервер на этом устройстве или укажи его IP — модели подтянутся сами.
              </Text>
            ) : (
              <>
                <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginBottom: 6 }}>
                  API КЛЮЧ
                </Text>
                <Input
                  value={apiKey}
                  onChangeText={setApiKey}
                  placeholder="sk-…"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {preset.keyUrl ? (
                  <Pressable onPress={() => Linking.openURL(preset.keyUrl!).catch(() => {})} style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 10 }}>
                    <AppIcon name="link" size={12} color={theme.accentHi} />
                    <Text style={{ color: theme.accentHi, fontSize: 12 }}>Взять ключ у {preset.name}</Text>
                  </Pressable>
                ) : null}
              </>
            )}

            {err ? <Text style={{ color: theme.danger, fontSize: 11.5, marginTop: 12, lineHeight: 16 }}>{err}</Text> : null}

            <Button
              title={busy ? "Подключаю…" : "Подключить"}
              onPress={save}
              disabled={busy || !canSave}
              fullWidth
              style={{ marginTop: 20 }}
            />
            {busy ? <ActivityIndicator color={theme.mute} style={{ marginTop: 10 }} /> : null}
          </>
        ) : null}

        {/* ── Шаг 2б: свой endpoint — адрес и ключ ──────────── */}
        {custom ? (
          <>
            <Pressable onPress={reset} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 12 }}>
              <AppIcon name="arrow-left" size={14} color={theme.mute} />
              <Text style={{ color: theme.mute, fontSize: 11.5 }}>Все провайдеры</Text>
            </Pressable>

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginBottom: 6 }}>НАЗВАНИЕ</Text>
            <Input value={name} onChangeText={setName} placeholder="Например, свой сервер" />

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginTop: 14, marginBottom: 6 }}>АДРЕС ЧАТА</Text>
            <Input value={baseUrl} onChangeText={setBaseUrl} placeholder="https://…/v1/chat/completions" autoCapitalize="none" />

            <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono, letterSpacing: 1, marginTop: 14, marginBottom: 6 }}>КЛЮЧ · ЕСЛИ НУЖЕН</Text>
            <Input value={apiKey} onChangeText={setApiKey} placeholder="sk-…" autoCapitalize="none" />

            {err ? <Text style={{ color: theme.danger, fontSize: 11.5, marginTop: 12, lineHeight: 16 }}>{err}</Text> : null}

            <Button
              title={busy ? "Подключаю…" : "Подключить"}
              onPress={save}
              disabled={busy || !canSave}
              fullWidth
              style={{ marginTop: 20 }}
            />
            {busy ? <ActivityIndicator color={theme.mute} style={{ marginTop: 10 }} /> : null}
          </>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
