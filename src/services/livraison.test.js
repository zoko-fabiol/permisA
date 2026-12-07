import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createLivraisonService, getJavaScriptActions, inspectSourcePdf } from "./livraison.js";
import { PDFDocument } from "pdf-lib";
import muhammara from "@muhammara/native";

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const PDF_PATH = path.join(ROOT, "Permis A moto Cameroun - Guide et QCM.pdf");
const TELEPHONE_TEST = "612345678";

test("personnalise le PDF sans perdre ses pages, champs et scripts", async () => {
  const source = await readFile(PDF_PATH);
  const sourceInfo = await inspectSourcePdf(source);
  const service = await createLivraisonService(source);
  const encrypted = await service.personnaliser({
    nom: "Motard de test",
    telephone: TELEPHONE_TEST,
    reference: "PMA-TEST-00001"
  });

  const decrypted = new muhammara.PDFWStreamForBuffer();
  await muhammara.recryptAsync(
    new muhammara.PDFRStreamForBuffer(encrypted),
    decrypted,
    { password: TELEPHONE_TEST }
  );
  const document = await PDFDocument.load(decrypted.buffer);

  assert.equal(document.getPageCount(), 70);
  assert.equal(document.getForm().getFields().length, 168);
  assert.deepEqual(getJavaScriptActions(document), sourceInfo.scripts);
});

test("rejette une source qui n’est pas le PDF interactif attendu", async () => {
  const invalidPdf = await PDFDocument.create();
  invalidPdf.addPage();
  const bytes = Buffer.from(await invalidPdf.save());

  await assert.rejects(
    createLivraisonService(bytes),
    /70 pages/
  );
});
