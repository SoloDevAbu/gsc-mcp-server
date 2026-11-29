#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GscService } from "./gsc-client.js";
import { registerTools } from "./tools.js";

// Keys can live in the project's .env; values set in the MCP config env win.
const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (existsSync(envFile)) {
  const preset = { ...process.env };
  process.loadEnvFile(envFile);
  Object.assign(process.env, preset);
}

const server = new McpServer({ name: "gsc-mcp-server", version: "2.0.0" });
registerTools(server, new GscService());

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("GSC MCP Server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error starting GSC MCP server:", err);
  process.exit(1);
});
