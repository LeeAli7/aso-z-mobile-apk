// Смоук каталога MCP: состав, проверенные адреса, один тап и совпадение дублей.
import { readFileSync } from "node:fs";
import {
  MCP_CATALOG,
  catalogEntryById,
  catalogInput,
  isCatalogServer,
  normalizeMcpUrl,
} from "./mcpCatalog.ts";

let failed = 0;
function check(desc, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${desc}${extra ? "  => " + extra : ""}`);
  if (!ok) failed++;
}

const byAuth = (a) => MCP_CATALOG.filter((e) => e.auth === a);
const http = MCP_CATALOG.filter((e) => e.transport === "http");
const stdio = MCP_CATALOG.filter((e) => e.transport === "stdio");

check("в каталоге 16 серверов", MCP_CATALOG.length === 16, String(MCP_CATALOG.length));
check("без входа — 5 проверенных HTTP", byAuth("none").length === 5, String(byAuth("none").length));
check("OAuth — 7 HTTP, сервер отвечает 401", byAuth("oauth").length === 7, String(byAuth("oauth").length));
check("stdio — 4, с пометкой нужен рантайм", byAuth("runtime").length === 4, String(byAuth("runtime").length));
check("id уникальны", new Set(MCP_CATALOG.map((e) => e.id)).size === MCP_CATALOG.length);
check("descKey уникальны", new Set(MCP_CATALOG.map((e) => e.descKey)).size === MCP_CATALOG.length);

for (const e of http) {
  check(`${e.id}: HTTPS-адрес`, /^https:\/\//.test(e.url ?? ""), e.url);
  check(`${e.id}: нет command/args`, !e.command && !e.args);
  check(`${e.id}: дата проверки`, e.verifiedAt === "2026-12-19", e.verifiedAt ?? "—");
  check(`${e.id}: подтверждённый вход`, e.auth === "none" || e.auth === "oauth", e.auth);
}
for (const e of stdio) {
  check(`${e.id}: command+args есть`, !!e.command && Array.isArray(e.args) && e.args.length > 0);
  check(`${e.id}: помечен «нужен рантайм»`, e.auth === "runtime");
  check(`${e.id}: URL нет`, !e.url && !e.verifiedAt);
}

const fa = JSON.parse(readFileSync(new URL("../../node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/FontAwesome5Free.json", import.meta.url), "utf8"));
for (const e of MCP_CATALOG) {
  check(`${e.id}: иконка есть в FontAwesome5`, Object.prototype.hasOwnProperty.call(fa, e.icon), e.icon);
  check(`${e.id}: цвет плитки`, /^#[0-9A-Fa-f]{6}$/.test(e.color), e.color);
}

const deep = catalogEntryById("deepwiki");
check("catalogEntryById находит DeepWiki", deep?.name === "DeepWiki");
check("catalogEntryById(undefined) → undefined", catalogEntryById(undefined) === undefined);

const httpInput = catalogInput(deep);
check("один тап: HTTP-input", httpInput.transport === "http" && httpInput.url === "https://mcp.deepwiki.com/mcp" && httpInput.catalogId === "deepwiki" && !httpInput.command && !httpInput.args);
check("HTTP-input без лишнего", Object.keys(httpInput).sort().join(",") === "args,catalogId,command,name,transport,url", Object.keys(httpInput).sort().join(","));

const fs = catalogEntryById("filesystem");
const fsInput = catalogInput(fs);
check("один тап: stdio-input", fsInput.transport === "stdio" && fsInput.command === "npx" && fsInput.args?.includes("@modelcontextprotocol/server-filesystem") && fsInput.catalogId === "filesystem" && !fsInput.url);

check("URL нормализуется", normalizeMcpUrl(" https://mcp.linear.app/mcp/// ") === "https://mcp.linear.app/mcp");
check("catalogInput deepwiki — проверенный", deep?.url === "https://mcp.deepwiki.com/mcp");

const github = catalogEntryById("github");
check("матч по catalogId", isCatalogServer({ catalogId: "github" }, github));
check("матч GitHub по URL без слэша", isCatalogServer({ transport: "http", url: "https://api.githubcopilot.com/mcp", target: "https://api.githubcopilot.com/mcp" }, github));
check("матч GitHub по target из UI", isCatalogServer({ transport: "http", target: "https://api.githubcopilot.com/mcp/" }, github));
check("чужой URL не матч", !isCatalogServer({ transport: "http", target: "https://api.githubcopilot.com/mcp/other" }, github));
check("HTTP и stdio не перепутаны", !isCatalogServer({ transport: "http", target: "npx -y @modelcontextprotocol/server-filesystem" }, fs));
check("матч stdio по цели", isCatalogServer({ transport: "stdio", target: "npx -y @modelcontextprotocol/server-filesystem" }, fs));
check("матч stdio по command+args", isCatalogServer({ transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] }, fs));
check("чужой stdio не матч", !isCatalogServer({ transport: "stdio", target: "npx -y other-server" }, fs));
check("пустой сервер не матч", !isCatalogServer({}, fs));

console.log(failed ? `\n${failed} FAILED` : "\nALL PASS");
process.exit(failed ? 1 : 0);
