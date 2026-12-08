import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { seedPrivatePdf } from "../src/services/private-pdf.js";

const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || "livre-permis-a";
const netlifyCommand = process.platform === "win32"
  ? path.join(process.env.APPDATA || "", "npm", "netlify.cmd")
  : "netlify";

function getServiceAccountJson() {
  const configured = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (configured) return configured;
  if (process.platform === "win32" && !existsSync(netlifyCommand)) {
    throw new Error("Netlify CLI est introuvable. Connectez-vous avec npm run netlify:deploy avant de synchroniser le PDF.");
  }

  const result = spawnSync(netlifyCommand, [
    "env:get",
    "FIREBASE_SERVICE_ACCOUNT_JSON",
    "--context",
    "production",
    "--scope",
    "functions"
  ], {
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.trim()) {
    throw new Error("Impossible de récupérer le compte de service Firebase depuis Netlify.");
  }
  return result.stdout.trim();
}

const rawServiceAccount = getServiceAccountJson();
let serviceAccount;
try {
  serviceAccount = JSON.parse(rawServiceAccount);
} catch (error) {
  if (!(error instanceof SyntaxError)) throw error;
  throw new Error("La configuration Firebase Netlify ne contient pas un JSON valide.");
}

if (serviceAccount.project_id !== projectId ||
    typeof serviceAccount.client_email !== "string" ||
    typeof serviceAccount.private_key !== "string") {
  throw new Error("Le compte de service Firebase ne correspond pas au projet ou est incomplet.");
}
serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");

const app = initializeApp({
  credential: cert(serviceAccount),
  projectId
}, "permis-a-firestore-pdf-sync");

try {
  const pdfPath = path.resolve(
    process.env.LIVRE_PDF_CHEMIN?.trim() ||
      path.join(process.cwd(), "Permis A moto Cameroun - Guide et QCM.pdf")
  );
  const result = await seedPrivatePdf(getFirestore(app), pdfPath);
  console.log(`PDF Firestore ${result.created ? "enregistré" : "déjà synchronisé"} (${result.bytes} octets).`);
} finally {
  await app.delete();
}
