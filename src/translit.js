// Names typed in Cyrillic find Latin names and back: both sides become one rough Latin spelling, and that is compared.
// «лиза» finds «Елизавета» and «Liza», «hristina» finds «Христина». The /stats page gets the same function as text.
export function nameKey(s) {
  const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', ё: 'e', є: 'ye', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'yi', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  let t = '';
  for (const ch of String(s || '').toLowerCase()) t += CYR[ch] ?? ch;
  // Spellings of one sound become one: kh and h, ph and f, w and v, x and ks, c and k, j and y and i; doubled letters become one.
  return t.replace(/kh/g, 'h').replace(/ph/g, 'f').replace(/w/g, 'v').replace(/x/g, 'ks').replace(/ck/g, 'k').replace(/[cq]/g, 'k').replace(/[jy]/g, 'i').replace(/(.)\1+/g, '$1');
}

// Whether the typed text is found in the name (as typed, or in the rough Latin spelling).
export function nameMatches(name, query) {
  // A leading @ is a username typed as Telegram shows it.
  const q = String(query || '').trim().toLowerCase().replace(/^@/, '');
  if (!q) return true;
  if (String(name || '').toLowerCase().includes(q)) return true;
  const k = nameKey(q);
  return !!k && nameKey(name).includes(k);
}
