/**
 * mcpCatalog.ts — проверенный каталог MCP-серверов для добавления в один тап.
 *
 * HTTP-адреса проверены живым JSON-RPC 19.12.2026:
 * - auth: "none"  — initialize + tools/list отвечают 200 без авторизации;
 * - auth: "oauth" — сервер отвечает 401 и требует OAuth/вход;
 * - auth: "runtime" — stdio-сервер (npx/uvx), нужен встроенный рантайм.
 * Stripe не включён: требует MCP protocol 2025-06-18, а клиент пока
 * работает на 2024-11-05 и получает 400 до входа.
 */
import type { Translation } from "../i18n/index";

export interface McpCatalogEntry {
  id: string;
  name: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  auth: "none" | "oauth" | "runtime";
  /** Иконка FontAwesome5 (brand или обычная). */
  icon: string;
  color: string;
  iconColor?: string;
  descKey: keyof Translation;
  /** Есть только у реально проверенных по сети HTTP-адресов. */
  verifiedAt?: string;
}

const VERIFIED = "2026-12-19";

export const MCP_CATALOG: McpCatalogEntry[] = [
  // HTTP · initialize 200 без входа
  {
    id: "deepwiki",
    name: "DeepWiki",
    transport: "http",
    url: "https://mcp.deepwiki.com/mcp",
    auth: "none",
    icon: "book-open",
    color: "#6D28D9",
    descKey: "mcp_cat_deepwiki_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "microsoft-learn",
    name: "Microsoft Learn",
    transport: "http",
    url: "https://learn.microsoft.com/api/mcp",
    auth: "none",
    icon: "microsoft",
    color: "#0F6CBD",
    descKey: "mcp_cat_microsoft_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "context7",
    name: "Context7",
    transport: "http",
    url: "https://mcp.context7.com/mcp",
    auth: "none",
    icon: "layer-group",
    color: "#111827",
    descKey: "mcp_cat_context7_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    transport: "http",
    url: "https://huggingface.co/mcp",
    auth: "none",
    icon: "smile",
    color: "#FFD21E",
    iconColor: "#111827",
    descKey: "mcp_cat_huggingface_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "cloudflare",
    name: "Cloudflare Docs",
    transport: "http",
    url: "https://docs.mcp.cloudflare.com/mcp",
    auth: "none",
    icon: "cloudflare",
    color: "#F38020",
    iconColor: "#1C1917",
    descKey: "mcp_cat_cloudflare_desc",
    verifiedAt: VERIFIED,
  },
  // HTTP · сервер отвечает 401, нужен вход OAuth/токен
  {
    id: "github",
    name: "GitHub",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "oauth",
    icon: "github",
    color: "#24292F",
    descKey: "mcp_cat_github_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "linear",
    name: "Linear",
    transport: "http",
    url: "https://mcp.linear.app/mcp",
    auth: "oauth",
    icon: "stream",
    color: "#5E6AD2",
    descKey: "mcp_cat_linear_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "notion",
    name: "Notion",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    auth: "oauth",
    icon: "book",
    color: "#111827",
    descKey: "mcp_cat_notion_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "supabase",
    name: "Supabase",
    transport: "http",
    url: "https://mcp.supabase.com/mcp",
    auth: "oauth",
    icon: "bolt",
    color: "#3ECF8E",
    iconColor: "#052E1F",
    descKey: "mcp_cat_supabase_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "vercel",
    name: "Vercel",
    transport: "http",
    url: "https://mcp.vercel.com",
    auth: "oauth",
    icon: "caret-up",
    color: "#000000",
    descKey: "mcp_cat_vercel_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "figma",
    name: "Figma",
    transport: "http",
    url: "https://mcp.figma.com/mcp",
    auth: "oauth",
    icon: "figma",
    color: "#1E1E1E",
    descKey: "mcp_cat_figma_desc",
    verifiedAt: VERIFIED,
  },
  {
    id: "sentry",
    name: "Sentry",
    transport: "http",
    url: "https://mcp.sentry.dev/mcp",
    auth: "oauth",
    icon: "shield-alt",
    color: "#362D59",
    descKey: "mcp_cat_sentry_desc",
    verifiedAt: VERIFIED,
  },
  // stdio · нужен встроенный рантайм на телефоне
  {
    id: "filesystem",
    name: "Filesystem",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem"],
    auth: "runtime",
    icon: "folder",
    color: "#475569",
    descKey: "mcp_cat_filesystem_desc",
  },
  {
    id: "git",
    name: "Git",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-git"],
    auth: "runtime",
    icon: "code-branch",
    color: "#F05032",
    descKey: "mcp_cat_git_desc",
  },
  {
    id: "memory",
    name: "Memory",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    auth: "runtime",
    icon: "brain",
    color: "#0F766E",
    descKey: "mcp_cat_memory_desc",
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    auth: "runtime",
    icon: "list-ol",
    color: "#7C3AED",
    descKey: "mcp_cat_sequential_desc",
  },
];

export interface McpCatalogInput {
  name: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  catalogId: string;
}

/** Данные для addMcpServer: один тап из каталога, без ручного ввода. */
export function catalogInput(entry: McpCatalogEntry): McpCatalogInput {
  return {
    name: entry.name,
    transport: entry.transport,
    url: entry.transport === "http" ? entry.url : undefined,
    command: entry.transport === "stdio" ? entry.command : undefined,
    args: entry.transport === "stdio" ? entry.args : undefined,
    catalogId: entry.id,
  };
}

/** Нормализуем URL для сравнения: схемы/хвостовой слэш не делают дубль. */
export function normalizeMcpUrl(url: string): string {
  return String(url ?? "").trim().replace(/\/+$/, "");
}

export function catalogEntryById(id: string | undefined): McpCatalogEntry | undefined {
  if (!id) return undefined;
  return MCP_CATALOG.find((e) => e.id === id);
}

/** Совпадает ли сохранённый сервер с записью каталога (по catalogId или цели). */
export function isCatalogServer(
  server: {
    catalogId?: string;
    transport?: string;
    url?: string;
    command?: string;
    args?: string[];
    target?: string;
  },
  entry: McpCatalogEntry,
): boolean {
  if (server.catalogId === entry.id) return true;
  if (entry.transport === "http") {
    const target = entry.url ? normalizeMcpUrl(entry.url) : "";
    const sUrl = server.url ?? (server.transport === "http" ? server.target : "");
    return !!target && !!sUrl && normalizeMcpUrl(sUrl) === target;
  }
  if (server.transport === "stdio" || !server.transport) {
    const saved = [server.command ?? "", ...(server.args ?? [])].join(" ").trim() ||
      String(server.target ?? "").trim();
    const want = [entry.command ?? "", ...(entry.args ?? [])].join(" ").trim();
    return !!saved && saved === want;
  }
  return false;
}
