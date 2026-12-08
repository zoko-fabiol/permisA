import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadPrivatePdf, seedPrivatePdf } from "./private-pdf.js";

const DOCUMENT_KEY = "private_assets/permis-a-guide";

function createMemoryDb(initialDocument) {
  const documents = new Map();
  if (initialDocument) documents.set(DOCUMENT_KEY, initialDocument);

  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          const key = `${name}/${id}`;
          return {
            async get() {
              const record = documents.get(key);
              return { exists: Boolean(record), data: () => record };
            },
            async create(record) {
              if (documents.has(key)) {
                const error = new Error("Document already exists.");
                error.code = 6;
                throw error;
              }
              documents.set(key, record);
            }
          };
        }
      };
    }
  };
}

async function withPdfFile(content, callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "permis-a-pdf-"));
  const filePath = path.join(directory, "guide.pdf");
  try {
    await writeFile(filePath, content);
    return await callback(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("stocke le PDF dans Firestore et le relit sans fichier local", async () => {
  const source = Buffer.from("%PDF-1.7 private test");
  const db = createMemoryDb();

  await withPdfFile(source, async filePath => {
    const firstRead = await loadPrivatePdf(db, filePath);
    assert.deepEqual(firstRead, source);
    assert.equal(db.documents.get(DOCUMENT_KEY).contentType, "application/pdf");

    const secondRead = await loadPrivatePdf(db, `${filePath}.absent`);
    assert.deepEqual(secondRead, source);
  });
});

test("seed refuse de remplacer un PDF Firestore différent", async () => {
  const db = createMemoryDb({
    pdfBase64: Buffer.from("%PDF-1.7 stored").toString("base64"),
    sha256: "incorrect",
    contentType: "application/pdf"
  });

  await withPdfFile(Buffer.from("%PDF-1.7 local"), async filePath => {
    await assert.rejects(seedPrivatePdf(db, filePath), /empreinte/);
  });
});

test("refuse un PDF trop grand pour un document Firestore", async () => {
  const db = createMemoryDb();
  const oversizedPdf = Buffer.alloc(1024 * 1024 + 1);

  await withPdfFile(oversizedPdf, async filePath => {
    await assert.rejects(seedPrivatePdf(db, filePath), /limite sûre/);
  });
});
