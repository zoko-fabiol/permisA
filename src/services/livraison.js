import { randomBytes } from "node:crypto";
import { PDFDict, PDFDocument, PDFName, PDFRef, StandardFonts, degrees, rgb } from "pdf-lib";
import muhammara from "@muhammara/native";

const EXPECTED_PAGE_COUNT = 70;
const EXPECTED_FIELD_COUNT = 168;
const ALLOWED_PERMISSIONS = muhammara.Recipe.prototype.permission([
  muhammara.Recipe.Permission.PRINT,
  muhammara.Recipe.Permission.FILL_FORM
].join(","));

function lookup(document, object) {
  return object instanceof PDFRef ? document.context.lookup(object) : object;
}

function addJavaScriptAction(document, action, scripts) {
  const resolved = lookup(document, action);
  if (!(resolved instanceof PDFDict)) return;

  const type = lookup(document, resolved.get(PDFName.of("S")));
  if (!(type instanceof PDFName) || type.toString() !== "/JavaScript") return;

  const code = lookup(document, resolved.get(PDFName.of("JS")));
  if (typeof code?.decodeText === "function") scripts.push(code.decodeText());
}

export function getJavaScriptActions(document) {
  const scripts = [];
  for (const field of document.getForm().getFields()) {
    for (const widget of field.acroField.getWidgets()) {
      addJavaScriptAction(document, widget.dict.get(PDFName.of("A")), scripts);
      const additionalActions = lookup(document, widget.dict.get(PDFName.of("AA")));
      if (additionalActions instanceof PDFDict) {
        for (const key of additionalActions.keys()) {
          addJavaScriptAction(document, additionalActions.get(key), scripts);
        }
      }
    }
  }
  return scripts;
}

export async function inspectSourcePdf(pdfBytes) {
  const document = await PDFDocument.load(pdfBytes);
  const fieldCount = document.getForm().getFields().length;
  const scripts = getJavaScriptActions(document);
  if (document.getPageCount() !== EXPECTED_PAGE_COUNT) {
    throw new Error(`Le PDF source doit contenir ${EXPECTED_PAGE_COUNT} pages.`);
  }
  if (fieldCount !== EXPECTED_FIELD_COUNT) {
    throw new Error(`Le PDF source doit contenir ${EXPECTED_FIELD_COUNT} champs de formulaire.`);
  }
  if (scripts.length === 0) {
    throw new Error("Aucune action JavaScript de formulaire n’a été détectée dans le PDF source.");
  }
  return { pages: document.getPageCount(), fields: fieldCount, scripts };
}

function pdfSafeText(value) {
  return value.normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7E]/g, "?");
}

async function encryptPdf(pdfBytes, telephone) {
  const output = new muhammara.PDFWStreamForBuffer();
  const ownerPassword = randomBytes(32).toString("base64url");
  await muhammara.recryptAsync(
    new muhammara.PDFRStreamForBuffer(pdfBytes),
    output,
    {
      userPassword: telephone,
      ownerPassword,
      userProtectionFlag: ALLOWED_PERMISSIONS
    }
  );
  if (!output.buffer?.length) throw new Error("Le chiffrement du PDF n’a produit aucun fichier.");
  return output.buffer;
}

async function customizePdf(sourcePdf, { nom, telephone, reference }) {
  if (typeof nom !== "string" || nom.trim().length < 2 || nom.length > 60) {
    throw new Error("Nom invalide pour la personnalisation du PDF.");
  }
  if (typeof telephone !== "string" || !/^6\d{8}$/.test(telephone)) {
    throw new Error("Le numéro de téléphone doit contenir 9 chiffres.");
  }
  if (typeof reference !== "string" || reference.length < 1 || reference.length > 30) {
    throw new Error("Référence de commande invalide.");
  }

  const original = await inspectSourcePdf(sourcePdf);
  const document = await PDFDocument.load(sourcePdf);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const name = pdfSafeText(nom.trim());
  const watermark = `${name} - +237 ${telephone}`;
  const footer = `Exemplaire personnel de ${name} - +237 ${telephone} - Ref. ${pdfSafeText(reference)} - Partage interdit`;

  for (const page of document.getPages()) {
    const { width, height } = page.getSize();
    const watermarkSize = 30;
    const watermarkWidth = font.widthOfTextAtSize(watermark, watermarkSize);
    page.drawText(watermark, {
      x: (width - watermarkWidth) / 2,
      y: height / 2,
      size: watermarkSize,
      font,
      color: rgb(0.55, 0.55, 0.55),
      opacity: 0.07,
      rotate: degrees(45)
    });

    const footerSize = Math.min(7, (width - 36) / font.widthOfTextAtSize(footer, 7));
    page.drawText(footer, {
      x: 18,
      y: 12,
      size: footerSize,
      font,
      color: rgb(0.78, 0.05, 0.12)
    });
  }

  const personalized = Buffer.from(await document.save());
  const checked = await PDFDocument.load(personalized);
  const after = {
    pages: checked.getPageCount(),
    fields: checked.getForm().getFields().length,
    scripts: getJavaScriptActions(checked)
  };
  if (after.pages !== original.pages || after.fields !== EXPECTED_FIELD_COUNT) {
    throw new Error("La personnalisation a modifié la structure ou les champs du PDF.");
  }
  if (JSON.stringify(after.scripts) !== JSON.stringify(original.scripts)) {
    throw new Error("La personnalisation a modifié les actions JavaScript des QCM.");
  }

  return encryptPdf(personalized, telephone);
}

export async function createLivraisonService(sourcePdf) {
  if (!Buffer.isBuffer(sourcePdf) || sourcePdf.length === 0) {
    throw new Error("Le PDF source est absent ou vide.");
  }
  await inspectSourcePdf(sourcePdf);
  const cachedPdf = Buffer.from(sourcePdf);

  return Object.freeze({
    personnaliser: (data) => customizePdf(cachedPdf, data),
    inspecter: () => inspectSourcePdf(cachedPdf)
  });
}
