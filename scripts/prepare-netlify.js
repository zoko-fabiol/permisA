import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const nativePackage = path.resolve("node_modules", "@muhammara", "native");
const sourceDirectories = [
  path.join(nativePackage, "src"),
  path.join(nativePackage, "openssl-build")
];

if (!sourceDirectories.some(existsSync)) {
  console.log("Aucune source C++ Muhammara à retirer.");
} else {
  const cleanupScript = path.join(nativePackage, "scripts", "remove-source.js");
  if (!existsSync(cleanupScript)) {
    throw new Error("Sources C++ Muhammara présentes, mais script de nettoyage introuvable.");
  }

  const result = spawnSync(process.execPath, [cleanupScript], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
