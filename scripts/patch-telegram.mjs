// GramJS ships an old API schema (layer 198). Newer Telegram features (polls with added options and their
// service messages) arrive empty for it. This puts the newer schema in place; it runs on every dev/build start.
// It also turns the library's alert() on an unknown TL id into a console warning: after a sleep of the computer Telegram
// answers a request nobody waits for any more, and the window only gets in the way.
// It also points the library's crypto (CryptoFile) at its own browser implementation (see below).
// It also makes the list of chats skip Telegram's «Community» chats: the library cannot give them an id and the whole list
// (the first start on a new device searches it for the chat) failed with «Cannot cast Community to any kind of int».
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LAYER = 236;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tl = path.join(root, 'node_modules/telegram/tl');

export function patchTelegram() {
  if (!fs.existsSync(tl)) return;
  let changed = false;
  const schema = fs.readFileSync(path.join(root, 'vendor/apiTl.js'));
  const target = path.join(tl, 'apiTl.js');
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(schema)) {
    fs.writeFileSync(target, schema);
    changed = true;
  }
  const all = path.join(tl, 'AllTLObjects.js');
  const code = fs.readFileSync(all, 'utf8');
  const next = code.replace(/exports\.LAYER = \d+;/, `exports.LAYER = ${LAYER};`);
  if (next !== code) {
    fs.writeFileSync(all, next);
    changed = true;
  }
  const errors = path.join(root, 'node_modules/telegram/errors/Common.js');
  const eCode = fs.readFileSync(errors, 'utf8');
  const eNext = eCode.replace(/alert\(`Missing MTProto Entity/, 'console.warn(`Missing MTProto Entity');
  if (eNext !== eCode) {
    fs.writeFileSync(errors, eNext);
    changed = true;
  }
  const dialogs = path.join(root, 'node_modules/telegram/client/dialogs.js');
  const dCode = fs.readFileSync(dialogs, 'utf8');
  const dNext = dCode
    .replace(/entity instanceof tl_1\.Api\.ChatEmpty\) \{/, "entity instanceof tl_1.Api.ChatEmpty ||\n                entity.className === 'Community' || entity.className === 'CommunityForbidden') {")
    .replace(/if \(d instanceof tl_1\.Api\.DialogFolder\) \{/, "if (d instanceof tl_1.Api.DialogFolder || d.className === 'DialogCommunity') {");
  if (dNext !== dCode) {
    fs.writeFileSync(dialogs, dNext);
    changed = true;
  }
  // In the browser the library's hashing, random bytes and password key go through its own browser crypto (Web Crypto),
  // not through Node's crypto module: the browser copy of that module (crypto-browserify) adds about 700 KB to the app.
  const cryptoFile = path.join(root, 'node_modules/telegram/CryptoFile.js');
  const cNext = '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.default = require("./crypto/crypto");\n';
  if (fs.readFileSync(cryptoFile, 'utf8') !== cNext) {
    fs.writeFileSync(cryptoFile, cNext);
    changed = true;
  }
  // The dev server keeps a prebuilt copy of the library; drop it when the library was patched.
  if (changed) fs.rmSync(path.join(root, 'node_modules/.vite'), { recursive: true, force: true });
}
