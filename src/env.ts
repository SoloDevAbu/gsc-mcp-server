/**
 * Loads the project's .env. Import this FIRST in every entry point: ES modules run
 * their imports before their own body, so a module that reads process.env at the top
 * level would otherwise see the environment before .env is applied.
 *
 * The file is `../.env` relative to this module (src/ and dist/ both sit one level
 * below the project root), whatever the working directory is. Variables already set in
 * the environment, for example by the MCP client config, win over .env.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (existsSync(envFile)) {
  const preset = { ...process.env };
  process.loadEnvFile(envFile);
  Object.assign(process.env, preset);
}
