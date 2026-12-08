import { copyFileSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

const projectRoot = process.cwd();
const nativeBinding = path.join(
  projectRoot,
  "node_modules",
  "@muhammara",
  "native",
  "binding",
  "napi-v8",
  "muhammara.node"
);
const backupBinding = path.join(os.tmpdir(), `permis-a-muhammara-${randomUUID()}.node`);
const netlifyCommand = process.platform === "win32"
  ? path.join(process.env.APPDATA || "", "npm", "netlify.cmd")
  : "netlify";

if (!existsSync(nativeBinding)) {
  throw new Error("Binaire Muhammara introuvable. Installez d’abord les dépendances npm.");
}
if (!existsSync(netlifyCommand)) {
  throw new Error("Netlify CLI introuvable. Installez-le avec npm install --global netlify-cli.");
}

copyFileSync(nativeBinding, backupBinding);
try {
  const result = spawnSync(netlifyCommand, ["deploy", "--build", "--prod"], {
    cwd: projectRoot,
    env: { ...process.env, NETLIFY_TARGET_PLATFORM: "linux" },
    shell: process.platform === "win32",
    stdio: "inherit"
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  copyFileSync(backupBinding, nativeBinding);
  rmSync(backupBinding, { force: true });
}
