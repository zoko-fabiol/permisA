import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app } from "./server.js";

let server;
let baseUrl;

before(async () => {
  await new Promise(resolve => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
});

test("sert le site et ses ressources depuis public/", async () => {
  const [page, stylesheet, script, image] = await Promise.all([
    fetch(baseUrl + "/"),
    fetch(baseUrl + "/css/style.css"),
    fetch(baseUrl + "/js/app.js"),
    fetch(baseUrl + "/assets/couverture.jpg")
  ]);

  assert.equal(page.status, 200);
  assert.match(await page.text(), /Permis A moto au Cameroun/);
  assert.equal(stylesheet.status, 200);
  assert.equal(script.status, 200);
  assert.equal(image.status, 200);
});

test("ne sert pas les fichiers du projet hors de public/", async () => {
  const source = await fetch(baseUrl + "/server.js");
  const missing = await fetch(baseUrl + "/not-found");

  assert.equal(source.status, 404);
  assert.equal(missing.status, 404);
});

test("expose le contrôle de santé du serveur", async () => {
  const response = await fetch(baseUrl + "/healthz");

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});
