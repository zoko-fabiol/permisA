import { emitKeypressEvents } from "node:readline";
import bcrypt from "bcrypt";

function readHiddenPassword() {
  const input = process.stdin;
  const output = process.stdout;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Exécutez ce script dans un terminal interactif.");
  }

  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  output.write("Mot de passe administrateur (12 à 72 octets) : ");

  return new Promise((resolve, reject) => {
    let password = "";
    const cleanup = () => {
      input.removeListener("keypress", onKeypress);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
    };
    const onKeypress = (character, key = {}) => {
      if (key.ctrl && key.name === "c") {
        cleanup();
        reject(new Error("Opération annulée."));
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        cleanup();
        resolve(password);
        return;
      }
      if (key.name === "backspace") {
        if (password.length) {
          password = password.slice(0, -1);
          output.write("\b \b");
        }
        return;
      }
      if (character && !key.ctrl && !key.meta && !/[\u0000-\u001f\u007f]/.test(character)) {
        password += character;
        output.write("*");
      }
    };
    input.on("keypress", onKeypress);
  });
}

try {
  const password = await readHiddenPassword();
  const length = Buffer.byteLength(password, "utf8");
  if (length < 12 || length > 72) {
    throw new Error("Le mot de passe doit contenir entre 12 et 72 octets UTF-8.");
  }
  const hash = await bcrypt.hash(password, 12);
  console.log(`ADMIN_MOT_DE_PASSE_HASH=${hash}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
