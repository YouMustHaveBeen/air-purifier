// Makes reactions.json (the file for the Import button in the settings) from the export of the chat made by Telegram Desktop:
// node scripts/reactions-from-export.mjs path/to/result.json path/to/reactions.json YYYY-MM-DD
// The last day is the last whole day of stats.json: later messages are left to the app, which counts them from the chat.
import { readFileSync, writeFileSync } from 'node:fs';
import { addExportMessage, emptyFile } from '../src/reactions.js';

const [from, to, last] = process.argv.slice(2);
if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(last || '')) { console.error('Usage: node scripts/reactions-from-export.mjs result.json reactions.json YYYY-MM-DD'); process.exit(1); }
const exp = JSON.parse(readFileSync(from, 'utf8'));
const file = emptyFile(last, exp.id);
for (const m of exp.messages) {
  if (m.type !== 'message' || !m.from_id || !m.reactions?.length) continue;
  const day = String(m.date).slice(0, 10);
  if (day > last) continue;
  addExportMessage(file, m, day);
}
writeFileSync(to, JSON.stringify(file));
console.log(`messages waiting for Telegram: ${Object.keys(file.open).length}, channels left out of common likes: ${file.skip.join(" ")}, to ${file.to}`);
