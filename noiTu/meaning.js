'use strict';

// Strict Vietnamese lexicon lookup. Never ask an LLM to guess if a word exists.
// Source: Vietnamese wordlist compiled by duyet from Ho Ngoc Duc's wordlist.
// https://github.com/duyet/vietnamese-wordlist (GPL-2.0)
// A remote fetch is cached in memory per Render process. If loading fails,
// the bot does NOT approve any phrase by guessing.
const DICTIONARY_URL =
  'https://raw.githubusercontent.com/duyet/vietnamese-wordlist/' +
  '688b0953c8cdb21ee090ce80b83cefdb052fe2cd/Viet39K.txt';
const MAX_DICTIONARY_BYTES = 3 * 1024 * 1024;
let dictionary = null;
let inFlight = null;
let retryAfter = 0;

function normalizeWord(phrase) {
  return String(phrase || '').normalize('NFC').trim()
    .replace(/\s+/g, ' ').toLocaleLowerCase('vi-VN');
}

function parseDictionary(text) {
  const found = new Set();
  for (const entry of String(text).split(/\r?\n/)) {
    const term = normalizeWord(entry.replace(/^\uFEFF/, ''));
    // Use full entries, not individual syllables or substring matching.
    if (term && !/[()\d]/.test(term)) found.add(term);
  }
  return found;
}

async function loadDictionary() {
  if (dictionary) return dictionary;
  if (inFlight) return inFlight;
  if (Date.now() < retryAfter) return null;
  inFlight = (async () => {
    const response = await fetch(DICTIONARY_URL, {
      signal: AbortSignal.timeout(15000),
      redirect: 'error'
    });
    if (!response.ok) throw new Error('Từ điển HTTP ' + response.status);
    const size = Number(response.headers.get('content-length') || 0);
    if (size > MAX_DICTIONARY_BYTES) throw new Error('Từ điển quá lớn');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_DICTIONARY_BYTES) throw new Error('Từ điển quá lớn');
    const parsed = parseDictionary(buffer.toString('utf8'));
    if (parsed.size < 30000) throw new Error('Từ điển không đầy đủ');
    dictionary = parsed;
    console.log('[NoiTu] Đã nạp từ điển tiếng Việt:',parsed.size,'mục từ');
    return dictionary;
  })().catch(error => {
    retryAfter = Date.now() + 60000;
    console.error('[NoiTu] Không nạp được từ điển:',error.message);
    return null;
  }).finally(() => { inFlight = null; });
  return inFlight;
}

async function checkMeaning(phrase) {
  const terms = await loadDictionary();
  if (!terms) return { status:'unknown', reason:'Từ điển tạm thời chưa sẵn sàng.' };
  const word = normalizeWord(phrase);
  if (!word || !terms.has(word)) {
    return { status:'invalid', reason:'Không có cụm từ này trong từ điển tiếng Việt của trò chơi.' };
  }
  return { status:'valid', reason:'Có trong từ điển tiếng Việt.' };
}

module.exports = { checkMeaning, loadDictionary, parseDictionary, normalizeWord };
