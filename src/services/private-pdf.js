import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const COLLECTION = "private_assets";
const DOCUMENT_ID = "permis-a-guide";
const MAX_PDF_BYTES = 576 * 1024;

function hashPdf(pdf) {
  return createHash("sha256").update(pdf).digest("hex");
}

function validatePdf(pdf) {
  if (!Buffer.isBuffer(pdf) || pdf.length === 0) {
    throw new Error("Le PDF source est vide ou invalide.");
  }
  if (pdf.length > MAX_PDF_BYTES) {
    throw new Error("Le PDF dépasse la limite sûre de 576 Ko pour Firestore.");
  }
}

function decodeStoredPdf(snapshot) {
  const record = snapshot.data();
  if (typeof record.pdfBase64 !== "string" ||
      typeof record.sha256 !== "string" ||
      record.contentType !== "application/pdf") {
    throw new Error("Le document PDF privé Firestore est incomplet.");
  }

  const pdf = Buffer.from(record.pdfBase64, "base64");
  validatePdf(pdf);
  if (pdf.toString("base64") !== record.pdfBase64 || hashPdf(pdf) !== record.sha256) {
    throw new Error("L’empreinte du PDF privé Firestore ne correspond pas.");
  }
  return pdf;
}

function isAlreadyExists(error) {
  return error?.code === 6 ||
    error?.code === "already-exists" ||
    error?.code === "ALREADY_EXISTS";
}

async function createPdfIfMissing(reference, pdf) {
  try {
    await reference.create({
      pdfBase64: pdf.toString("base64"),
      sha256: hashPdf(pdf),
      contentType: "application/pdf",
      uploadedAt: new Date().toISOString()
    });
    return { pdf, created: true };
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const snapshot = await reference.get();
    if (!snapshot.exists) throw error;
    const storedPdf = decodeStoredPdf(snapshot);
    if (!storedPdf.equals(pdf)) {
      throw new Error("Un PDF différent existe déjà dans le document Firestore réservé au guide.");
    }
    return { pdf: storedPdf, created: false };
  }
}

function documentReference(db) {
  return db.collection(COLLECTION).doc(DOCUMENT_ID);
}

export async function loadPrivatePdf(db, sourcePath) {
  const reference = documentReference(db);
  const snapshot = await reference.get();
  if (snapshot.exists) return decodeStoredPdf(snapshot);

  const pdf = await readFile(sourcePath);
  validatePdf(pdf);
  return (await createPdfIfMissing(reference, pdf)).pdf;
}

export async function seedPrivatePdf(db, sourcePath) {
  const pdf = await readFile(sourcePath);
  validatePdf(pdf);
  const reference = documentReference(db);
  const snapshot = await reference.get();
  if (snapshot.exists) {
    const storedPdf = decodeStoredPdf(snapshot);
    if (!storedPdf.equals(pdf)) {
      throw new Error("Un PDF différent existe déjà dans le document Firestore réservé au guide.");
    }
    return { created: false, bytes: storedPdf.length };
  }

  const result = await createPdfIfMissing(reference, pdf);
  return { created: result.created, bytes: result.pdf.length };
}
