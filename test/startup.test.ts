import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const TSX = import.meta.resolve("tsx");

test("env.ts is the first import of every entry point", () => {
  for (const file of ["index.ts", "daily.ts"]) {
    const first = readFileSync(join(SRC, file), "utf8").match(/^import .*$/m)?.[0] ?? "";
    assert.match(first, /^import "\.\/env\.js";/, file);
  }
});

test(".env is read next to the code, not from the working directory, and preset values win", () => {
  const root = mkdtempSync(join(tmpdir(), "gsc-env-"));
  try {
    for (const dir of ["src", "elsewhere"]) mkdirSync(join(root, dir));
    copyFileSync(join(SRC, "env.ts"), join(root, "src", "env.ts"));
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    writeFileSync(join(root, ".env"), "T_FILE=file\nT_PRESET=file\nT_EMPTY=file\n");
    writeFileSync(join(root, "elsewhere", ".env"), "T_FILE=wrong\n");
    // reader.ts reads process.env while it is being imported, like coverage.ts does.
    writeFileSync(join(root, "src", "reader.ts"), "export const seen = [process.env.T_FILE, process.env.T_PRESET, process.env.T_EMPTY];");
    writeFileSync(join(root, "src", "main.ts"), 'import "./env.js";\nimport { seen } from "./reader.js";\nconsole.log(JSON.stringify(seen));');
    const run = spawnSync(process.execPath, ["--import", TSX, join(root, "src", "main.ts")], {
      cwd: join(root, "elsewhere"),
      env: { ...process.env, T_PRESET: "preset", T_EMPTY: "" },
      encoding: "utf8",
    });
    assert.equal(run.stdout.trim(), '["file","preset",""]', run.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the whole googleapis package is never imported, and single APIs only on first use", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 10);
  for (const file of files) {
    const code = readFileSync(join(SRC, file), "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    assert.doesNotMatch(code, /(from|import\(|require\()\s*["']googleapis["']/, file);
    assert.doesNotMatch(code, /^import (?!type\b)[^;]*["']googleapis/m, file);
  }
});

test("the server answers initialize and lists the new tools without credentials", async () => {
  const child = spawn(process.execPath, ["--import", TSX, join(SRC, "index.ts")], {
    env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: "", GA4_PROPERTY_ID: "1" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
    const names = await new Promise<string[]>((resolve, reject) => {
      let buf = "";
      child.on("error", reject);
      child.on("exit", (code) => reject(new Error(`server exited with ${code}`)));
      child.stdout.on("data", (d) => {
        buf += d;
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
          const m = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          if (m.id === 1) {
            send({ method: "notifications/initialized" });
            send({ id: 2, method: "tools/list" });
          } else if (m.id === 2) resolve(m.result.tools.map((t: { name: string }) => t.name));
        }
      });
      send({
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      });
    });
    for (const name of ["gsc_query_report", "ga4_landing_pages", "ga4_events"]) assert.ok(names.includes(name), name);
  } finally {
    child.removeAllListeners("exit");
    child.kill();
  }
});

test("package.json and the server report the same version", () => {
  const { version } = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8"));
  assert.ok(readFileSync(join(SRC, "index.ts"), "utf8").includes(`version: "${version}"`));
});
