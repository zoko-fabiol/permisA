import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import muhammara from "@muhammara/native";
import { getJavaScriptActions, inspectSourcePdf, createLivraisonService } from "../src/services/livraison.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourcePath = process.argv[2] || process.env.LIVRE_PDF_CHEMIN ||
  path.join(ROOT, "Permis A moto Cameroun - Guide et QCM.pdf");
const testTelephone = "612345678";
const source = await readFile(sourcePath);
const original = await inspectSourcePdf(source);
const livraison = await createLivraisonService(source);
const encrypted = await livraison.personnaliser({
  nom: "Motard de test",
  telephone: testTelephone,
  reference: "PMA-TEST-00001"
});

const encryptedReader = new muhammara.PDFRStreamForBuffer(encrypted);
const noPasswordOutput = new muhammara.PDFWStreamForBuffer();
await assert.rejects(
  muhammara.recryptAsync(encryptedReader, noPasswordOutput)
);

const decryptedOutput = new muhammara.PDFWStreamForBuffer();
await muhammara.recryptAsync(
  new muhammara.PDFRStreamForBuffer(encrypted),
  decryptedOutput,
  { password: testTelephone }
);
assert.ok(decryptedOutput.buffer?.length, "Le PDF doit s’ouvrir avec le numéro de téléphone.");

const personalized = await PDFDocument.load(decryptedOutput.buffer);
assert.equal(personalized.getPageCount(), 70);
assert.equal(personalized.getForm().getFields().length, 168);
const personalizedActions = getJavaScriptActions(personalized);
assert.deepEqual(personalizedActions, original.scripts);

console.log("Test PDF réussi :");
console.log(`- pages : ${personalized.getPageCount()}`);
console.log(`- champs AcroForm : ${personalized.getForm().getFields().length}`);
console.log(`- actions JavaScript conservées : ${personalizedActions.length}`);
console.log("- mot de passe sans numéro : refusé");
console.log("- mot de passe avec numéro de test : accepté");
