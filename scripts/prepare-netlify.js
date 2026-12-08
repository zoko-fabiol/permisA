import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const nativePackage = path.resolve("node_modules", "@muhammara", "native");
const nativeVersion = JSON.parse(
  readFileSync(path.join(nativePackage, "package.json"), "utf8"),
).version;
const linuxPrebuilds = {
  "7.4.0": "4ad9933e798b5a12a3f8131335ae09229e966c2505631ea10768a9ae7cf3b0ba"
};
const sourceDirectories = [
  path.join(nativePackage, "src"),
  path.join(nativePackage, "openssl-build")
];

if (process.platform === "linux") {
  if (process.arch !== "x64") {
    throw new Error(`Binaire Muhammara Linux non configuré pour ${process.arch}.`);
  }

  const expectedHash = linuxPrebuilds[nativeVersion];
  if (!expectedHash) {
    throw new Error(`Aucune empreinte configurée pour Muhammara ${nativeVersion}.`);
  }

  const url = `https://github.com/julianhille/MuhammaraJS/releases/download/native-v${nativeVersion}/napi-v8-linux-x64-glibc.tar.gz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) {
    throw new Error(`Téléchargement du binaire Muhammara impossible : HTTP ${response.status}.`);
  }

  const archive = Buffer.from(await response.arrayBuffer());
  const actualHash = createHash("sha256").update(archive).digest("hex");
  if (actualHash !== expectedHash) {
    throw new Error("L’empreinte du binaire Muhammara téléchargé est invalide.");
  }

  const bindingDirectory = path.join(nativePackage, "binding");
  mkdirSync(bindingDirectory, { recursive: true });
  const extraction = spawnSync("tar", ["-xzf", "-", "-C", bindingDirectory], {
    input: archive,
    stdio: ["pipe", "inherit", "inherit"]
  });
  if (extraction.error) throw extraction.error;
  if (extraction.status !== 0) {
    throw new Error("Extraction du binaire Muhammara précompilé impossible.");
  }
  if (!existsSync(path.join(bindingDirectory, "napi-v8", "muhammara.node"))) {
    throw new Error("Le binaire Muhammara précompilé est absent après extraction.");
  }
  console.log("Binaire Muhammara Linux x64 précompilé installé et vérifié.");
}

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
