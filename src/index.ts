#!/usr/bin/env node
import "./env.js"; // must stay first: later imports read process.env
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GscService } from "./gsc-client.js";
import { registerTools } from "./tools.js";

const server = new McpServer({ name: "gsc-mcp-server", version: "2.1.0" });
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
