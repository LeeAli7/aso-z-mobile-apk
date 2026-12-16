/**
 * Хранилище — реальное дерево ASO, без shell и без зашитых папок.
 *
 * Список строится нативным `Directory.list()`: каталоги и файлы читаются
 * как есть, на любой глубине. Раньше строки разбирались регуляркой по
 * `ls -la`, и папки с setgid-битом (`drwxrws---` — так создаются все
 * каталоги внутри ASO) молча отбрасывались: в списке оставались только
 * файлы. Плюс список не перечитывался при возврате на экран.
 */
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import { Directory, File } from "expo-file-system";
import * as Clipboard from "expo-clipboard";
import { AppIcon } from "../design-system/components/AppIcon";
import { fonts } from "../theme/tokens";
import { useApp } from "../store/AppStore";
import { ASO_ROOT, asoUri, ensureAsoTreeDetailed, requestStorageAccess, refreshStorageStatus, useStorageStatus } from "../core/storage";
import { useIsTablet } from "../layout/useIsTablet";

type Entry = { name: string; dir: boolean; size: number };

const PREVIEW_LIMIT = 20_000;
const PREVIEW_MAX_FILE = 2_000_000;

const join = (base: string, name: string) => (base.endsWith("/") ? base + name : `${base}/${name}`);
const parentOf = (path: string) => {
  if (path === ASO_ROOT) return ASO_ROOT;
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return ASO_ROOT;
  const parent = path.slice(0, idx);
  return parent.startsWith(ASO_ROOT) ? parent : ASO_ROOT;
};

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} КБ`;
  return `${Math.round(bytes / 104857.6) / 10} МБ`;
}

export function StorageScreen({ navigation }: { navigation: any }) {
  const { theme } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();
  const status = useStorageStatus();
  const [path, setPath] = useState(ASO_ROOT);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ name: string; full: string; text: string; binary: boolean } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // Дерево создаём заранее, но неудачу не превращаем в «нет доступа»:
      // показываем сырую причину, а листинг всё равно пробуем.
      const tree = ensureAsoTreeDetailed();
      const dir = new Directory(asoUri(path));
      if (!dir.exists) {
        throw new Error(tree.error ? `не удалось открыть ${path}: ${tree.error}` : `папка не найдена: ${path}`);
      }
      const items = dir.list().map((item) => {
        const isDir = item instanceof Directory;
        const size = isDir ? 0 : Number((item as File).size ?? 0);
        return { name: item.name, dir: isDir, size };
      });
      items.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, "ru") : a.dir ? -1 : 1));
      setEntries(items);
    } catch (e: any) {
      setEntries([]);
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, [path]);

  // Перечитываем при каждом возврате на экран: агент мог записать файлы,
  // пока мы были в чате, а экран остаётся смонтированным.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const openFile = useCallback(async (full: string, name: string) => {
    setBusy(true);
    try {
      const f = new File(asoUri(full));
      if (!f.exists) throw new Error("файл исчез");
      if (f.size > PREVIEW_MAX_FILE) {
        setPreview({ name, full, text: `файл ${humanSize(f.size)} — предпросмотр доступен до 2 МБ`, binary: true });
        return;
      }
      const raw = f.textSync();
      const binary = /[\u0000-\u0008\u000E-\u001F]/.test(raw.slice(0, 4096));
      const text = raw.length > PREVIEW_LIMIT
        ? `${raw.slice(0, PREVIEW_LIMIT)}\n\n… показаны первые ${Math.round(PREVIEW_LIMIT / 1024)} КБ файла`
        : raw;
      setPreview({ name, full, text: binary ? "двоичный файл — предпросмотр недоступен" : text, binary });
    } catch (e: any) {
      setPreview({ name, full, text: `не удалось прочитать: ${String(e?.message || e)}`, binary: true });
    } finally {
      setBusy(false);
    }
  }, []);

  const removeEntry = useCallback(
    (full: string, name: string, dir: boolean) => {
      Alert.alert(dir ? "Удалить папку?" : "Удалить файл?", `${name}\n\nЭто навсегда.`, [
        { text: "Отмена", style: "cancel" },
        {
          text: "Удалить",
          style: "destructive",
          onPress: () => {
            try {
              const target = dir ? new Directory(asoUri(full)) : new File(asoUri(full));
              if (target.exists) target.delete();
            } catch (e: any) {
              Alert.alert("Не удалось удалить", String(e?.message || e));
            }
            setPreview(null);
            void load();
          },
        },
      ]);
    },
    [load],
  );

  const atRoot = path === ASO_ROOT;
  const relative = atRoot ? "Aso" : path.slice(ASO_ROOT.length + 1);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingLeft: isTablet ? 16 : 8, paddingTop: insets.top + 6, paddingBottom: 6 }}>
        {!atRoot && (
          <Pressable
            onPress={() => setPath(parentOf(path))}
            hitSlop={8}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
            accessibilityLabel="На уровень вверх"
          >
            <AppIcon name="arrow-left" size={22} color={theme.text} />
          </Pressable>
        )}
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: theme.text, fontSize: 22, fontWeight: "700" }}>
            Хранилище
          </Text>
          <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 11.5, fontFamily: fonts.mono, marginTop: 2 }}>
            {relative}
          </Text>
        </View>
        <Pressable
          onPress={() => void Clipboard.setStringAsync(path)}
          hitSlop={8}
          style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          accessibilityLabel="Скопировать путь"
        >
          <AppIcon name="copy" size={19} color={theme.dim} />
        </Pressable>
        <Pressable
          onPress={() => void load()}
          hitSlop={8}
          style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          accessibilityLabel="Обновить"
        >
          <AppIcon name="refresh" size={19} color={theme.dim} />
        </Pressable>
      </View>

      {status && (status.state === "denied" || (status.state === "unavailable" && Platform.OS === "android")) && (
        <View
          style={{
            marginHorizontal: 20,
            marginTop: 4,
            marginBottom: 8,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.border,
            backgroundColor: theme.surface,
            paddingHorizontal: 14,
            paddingVertical: 12,
          }}
        >
          <Text style={{ color: theme.text, fontSize: 14, fontWeight: "600" }}>
            {status.state === "denied" ? "Нет доступа к файлам ASO" : "Хранилище недоступно"}
          </Text>
          <Text style={{ color: theme.dim, fontSize: 12.5, lineHeight: 18, marginTop: 5 }}>
            {status.state === "denied"
              ? "Разрешение «Все файлы» отозвано — папки и файлы не читаются. Верните доступ, чтобы агент снова видел память и проекты."
              : status.message}
          </Text>
          {status.state === "unavailable" && !!status.detail && (
            <Text selectable style={{ color: theme.mute, fontSize: 10.5, lineHeight: 15, fontFamily: fonts.mono, marginTop: 8 }}>
              {status.detail}
            </Text>
          )}
          <Pressable
            onPress={() => (status.state === "denied" ? void requestStorageAccess() : void refreshStorageStatus(true))}
            accessibilityRole="button"
            accessibilityLabel={status.state === "denied" ? "Вернуть доступ к файлам" : "Проверить хранилище снова"}
            style={({ pressed }) => ({
              alignSelf: "flex-start",
              marginTop: 10,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 999,
              backgroundColor: pressed ? theme.surface2 : theme.bg,
              borderWidth: 1,
              borderColor: theme.border,
            })}
          >
            <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600" }}>
              {status.state === "denied" ? "Вернуть доступ" : "Проверить снова"}
            </Text>
          </Pressable>
        </View>
      )}

      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={theme.text} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24 }}
          refreshControl={<RefreshControl refreshing={busy} onRefresh={() => void load()} tintColor={theme.text} />}
        >
          {error ? (
            <Text style={{ color: theme.danger, fontSize: 12.5, fontFamily: fonts.mono, marginTop: 12 }}>{error}</Text>
          ) : entries.length === 0 ? (
            <Text style={{ color: theme.mute, fontSize: 13, marginTop: 16 }}>Пусто</Text>
          ) : (
            <View style={{ marginTop: 10 }}>
              {entries.map((e) => {
                const full = join(path, e.name);
                return (
                  <Pressable
                    key={full}
                    onPress={() => (e.dir ? setPath(full) : void openFile(full, e.name))}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      minHeight: 46,
                      paddingRight: 4,
                      borderRadius: 12,
                      backgroundColor: pressed ? theme.surface2 : "transparent",
                    })}
                    accessibilityLabel={e.dir ? `Открыть папку ${e.name}` : `Открыть файл ${e.name}`}
                  >
                    <AppIcon name={e.dir ? "folder" : "file"} size={18} color={e.dir ? theme.text : theme.dim} />
                    <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 15 }}>
                      {e.name}
                    </Text>
                    {!e.dir && <Text style={{ color: theme.mute, fontSize: 11, fontFamily: fonts.mono }}>{humanSize(e.size)}</Text>}
                    {e.dir && <AppIcon name="chevron-right" size={16} color={theme.mute} />}
                  </Pressable>
                );
              })}
            </View>
          )}
        </ScrollView>
      )}

      {preview && (
        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: theme.scrim }}>
          <Pressable style={{ flex: 1 }} onPress={() => setPreview(null)} accessibilityLabel="Закрыть" />
          <View
            style={{
              backgroundColor: theme.surface,
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              paddingTop: 18,
              paddingHorizontal: 20,
              paddingBottom: insets.bottom + 18,
              maxHeight: "72%",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 12 }}>
              <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 16, fontWeight: "600" }}>
                {preview.name}
              </Text>
              <Pressable onPress={() => setPreview(null)} hitSlop={8} style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }} accessibilityLabel="Закрыть">
                <AppIcon name="close" size={18} color={theme.dim} />
              </Pressable>
            </View>
            <Text style={{ color: theme.mute, fontSize: 11.5, fontFamily: fonts.mono, marginBottom: 10 }}>{preview.full}</Text>
            <ScrollView style={{ maxHeight: 380 }}>
              <Text selectable style={{ color: theme.text, fontSize: 12.5, lineHeight: 19, fontFamily: fonts.mono }}>
                {preview.text.trim() || "файл пуст"}
              </Text>
            </ScrollView>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 16, marginTop: 16 }}>
              <Pressable onPress={() => void Clipboard.setStringAsync(preview.full)} hitSlop={8}>
                <Text style={{ color: theme.text, fontSize: 15 }}>Скопировать путь</Text>
              </Pressable>
              <View style={{ flex: 1 }} />
              <Pressable onPress={() => removeEntry(preview.full, preview.name, false)} hitSlop={8} accessibilityLabel="Удалить файл">
                <Text style={{ color: theme.danger, fontSize: 15 }}>Удалить</Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {busy && (
        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={theme.text} />
        </View>
      )}
    </View>
  );
}
