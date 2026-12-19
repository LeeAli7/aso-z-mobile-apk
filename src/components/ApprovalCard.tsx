/**
 * ApprovalCard — карточка запроса разрешения прямо в ленте чата.
 *
 * Заменяет системный Alert и DOM-диалог: вопрос появляется в той сессии,
 * чей ход ждёт ответа, а у её строки в списке сессий горит бейдж. Кнопки:
 * один раз / в этой сессии / всегда этот тип / отклонить (схема Hermes).
 */
import React, { useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import Reanimated, { FadeInDown, FadeOut } from "react-native-reanimated";
import {
  getPendingApproval,
  resolveApproval,
  subscribeApprovals,
  type ApprovalDecision,
  type ApprovalRequest,
} from "../core/approvals";
import type { PermissionKind } from "../core/agentConfig";
import { t, type Lang } from "../i18n";
import { fonts, type Theme } from "../theme/tokens";

const KIND_KEY: Record<PermissionKind, "approval_kind_terminal" | "approval_kind_files" | "approval_kind_network"> = {
  terminal: "approval_kind_terminal",
  files: "approval_kind_files",
  network: "approval_kind_network",
};

function labels(lang: Lang, kinds: PermissionKind[]): string {
  return kinds.map((k) => t(lang, KIND_KEY[k] ?? "approval_kind_files")).join(", ");
}

function Action({
  label,
  onPress,
  tone,
  theme,
}: {
  label: string;
  onPress: () => void;
  tone: "primary" | "secondary" | "danger";
  theme: Theme;
}) {
  const bg = tone === "primary" ? theme.accent : theme.surface2;
  const fg = tone === "primary" ? theme.onAccent : tone === "danger" ? theme.danger : theme.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 12,
        borderRadius: 14,
        backgroundColor: bg,
        borderWidth: tone === "primary" ? 0 : 1,
        borderColor: theme.border,
        opacity: pressed ? 0.62 : 1,
      })}
    >
      <Text style={{ color: fg, fontSize: 13.5, fontWeight: tone === "primary" ? "600" : "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ApprovalCardView({
  req,
  theme,
  lang,
}: {
  req: ApprovalRequest;
  theme: Theme;
  lang: Lang;
}) {
  const kinds = labels(lang, req.kinds);
  const send = (d: ApprovalDecision) => {
    resolveApproval(req.id, d);
  };
  return (
    <Reanimated.View
      entering={FadeInDown.duration(200)}
      exiting={FadeOut.duration(140)}
      style={{
        marginTop: 10,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
        padding: 14,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 7 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.danger }} />
        <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: "600", flex: 1 }}>
          {t(lang, "approval_title")} · {kinds}
        </Text>
      </View>
      <Text style={{ color: theme.dim, fontSize: 12, lineHeight: 17, marginBottom: 8 }}>
        {req.background ? t(lang, "approval_background_hint") : t(lang, "approval_hint")}
      </Text>
      {req.detail ? (
        <View style={{ borderRadius: 11, backgroundColor: theme.codeBg, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 10 }}>
          <Text
            selectable
            style={{ color: theme.codeText, fontSize: 12, lineHeight: 17, fontFamily: fonts.mono }}
          >
            {req.detail}
          </Text>
        </View>
      ) : null}
      <View style={{ gap: 7 }}>
        <Action label={t(lang, "approval_once")} tone="primary" onPress={() => send("once")} theme={theme} />
        <View style={{ flexDirection: "row", gap: 7 }}>
          <Action label={t(lang, "approval_session")} tone="secondary" onPress={() => send("session")} theme={theme} />
          <Action label={t(lang, "approval_always")} tone="secondary" onPress={() => send("always")} theme={theme} />
        </View>
        <Action label={t(lang, "approval_deny")} tone="danger" onPress={() => send("deny")} theme={theme} />
      </View>
    </Reanimated.View>
  );
}

/** Слот в футере ленты: показывает только запрос своей сессии. */
export function ApprovalCardSlot({
  sessionId,
  theme,
  lang,
}: {
  sessionId: string;
  theme: Theme;
  lang: Lang;
}) {
  const req = useSyncExternalStore(
    subscribeApprovals,
    () => (sessionId ? getPendingApproval(sessionId) : null),
    () => null,
  );
  if (!req || !sessionId) return null;
  return <ApprovalCardView req={req} theme={theme} lang={lang} />;
}
