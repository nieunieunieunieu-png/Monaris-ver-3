'use strict';

// Strict Vietnamese lexicon lookup. Never ask an LLM to guess if a word exists.
// Source: Vietnamese wordlist compiled by duyet from Ho Ngoc Duc's wordlist.
// https://github.com/duyet/vietnamese-wordlist (GPL-2.0)
// A remote fetch is cached in memory per Render process. If loading fails,
// the bot does NOT approve any phrase by guessing.
// Expanded Vietnamese and Sino-Vietnamese vocabulary. The Viet74K list
// contains common Hán-Việt compounds (including "điểm xuyết", "điểm tâm").
// The Wiktionary-derived two-syllable list adds attested compounds.
// Sources: duyet/vietnamese-wordlist (GPL-2.0) and
// banhmi-collab/noi-tu-tieng-viet (CC BY-SA 4.0).
const SOURCES = [
  {
    name: 'Viet74K',
    url: 'https://raw.githubusercontent.com/duyet/vietnamese-wordlist/688b0953c8cdb21ee090ce80b83cefdb052fe2cd/Viet74K.txt',
    minimum: 65000
  },
  {
    name: 'Wiktionary two-syllable',
    url: 'https://raw.githubusercontent.com/banhmi-collab/noi-tu-tieng-viet/1f74a02589082e35f8e19220ff5c1cd5f65920e7/du_lieu/nguoi_choi.txt',
    minimum: 25000
  }
];
const MAX_DICTIONARY_BYTES = 4 * 1024 * 1024;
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

async function fetchWordlist(source) {
  const response = await fetch(source.url, {
    signal: AbortSignal.timeout(15000),
    redirect: 'error'
  });
  if (!response.ok) throw new Error(source.name + ' HTTP ' + response.status);
  const size = Number(response.headers.get('content-length') || 0);
  if (size > MAX_DICTIONARY_BYTES) throw new Error(source.name + ' quá lớn');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_DICTIONARY_BYTES) throw new Error(source.name + ' quá lớn');
  const words = parseDictionary(buffer.toString('utf8'));
  if (words.size < source.minimum) throw new Error(source.name + ' không đầy đủ');
  console.log('[NoiTu] Đã nạp', source.name, words.size, 'mục từ');
  return words;
}

async function loadDictionary() {
  if (dictionary) return dictionary;
  if (inFlight) return inFlight;
  if (Date.now() < retryAfter) return null;
  inFlight = (async () => {
    const results = await Promise.allSettled(SOURCES.map(fetchWordlist));
    const combined = new Set();
    let successful = 0;
    for (let index = 0; index < results.length; index++) {
      const result = results[index];
      if (result.status === 'fulfilled') {
        successful++;
        for (const term of result.value) combined.add(term);
      } else {
        console.warn('[NoiTu] Không nạp được nguồn', SOURCES[index].name,
          result.reason?.message || String(result.reason));
      }
    }
    // One source suffices; never approve arbitrary words on network failures.
    if (!successful || combined.size < 25000) throw new Error('Không có từ điển hợp lệ');
    dictionary = combined;
    console.log('[NoiTu] Tổng hợp từ điển tiếng Việt/Hán-Việt:', combined.size, 'mục từ');
    return dictionary;
  })().catch(error => {
    retryAfter = Date.now() + 60000;
    console.error('[NoiTu] Không nạp được từ điển:', error.message);
    return null;
  }).finally(() => { inFlight = null; });
  return inFlight;
}

async function checkMeaning(phrase) {
  const terms = await loadDictionary();
  if (!terms) return { status:'unknown', reason:'Từ điển tạm thời chưa sẵn sàng.' };
  const word = normalizeWord(phrase);
  if (!word || !terms.has(word)) {
    return { status:'invalid', reason:'Không tìm thấy cụm này trong danh mục tiếng Việt/Hán-Việt của trò chơi.' };
  }
  return { status:'valid', reason:'Có trong từ điển tiếng Việt.' };
}

// Pick only a valid two-syllable entry which has at least one possible
// different two-syllable continuation in the same dictionary.
function pickStartingPhrase(terms, rng = require('node:crypto').randomInt) {
  if (!terms?.size) return null;
  const starts = new Map();
  const candidates = [];
  for (const word of terms) {
    const parts = word.split(' ');
    if (parts.length !== 2 || !/^[\p{L}\p{M}]+$/u.test(parts[0]) ||
        !/^[\p{L}\p{M}]+$/u.test(parts[1])) continue;
    candidates.push({ word, first: parts[0], last: parts[1] });
    starts.set(parts[0], (starts.get(parts[0]) || 0) + 1);
  }
  const playable = candidates.filter(entry =>
    (starts.get(entry.last) || 0) > (entry.first === entry.last ? 1 : 0)
  );
  return playable.length ? playable[rng(playable.length)].word : null;
}
// null means the dictionary could not be checked, so never end the chain
// merely because of a temporary network failure.
async function hasAvailableContinuation(lastPhrase, usedPhrases = [], customWords = []) {
  const terms = await loadDictionary();
  if (!terms) return null;
  const last = normalizeWord(lastPhrase).split(' ').at(-1);
  if (!last) return null;
  const used = new Set(usedPhrases.map(normalizeWord));
  const canFollow = phrase => {
    if (used.has(phrase)) return false;
    const parts = phrase.split(' ');
    return parts.length === 2 && parts[0] === last &&
      parts.every(part => /^[\p{L}\p{M}]+$/u.test(part));
  };
  for (const phrase of terms) {
    if (canFollow(phrase)) return true;
  }
  for (const phrase of customWords.map(normalizeWord)) {
    if (canFollow(phrase)) return true;
  }
  return false;
}

async function randomStartingPhrase() {
  const terms = await loadDictionary();
  if (terms) return pickStartingPhrase(terms);
  // Verified entries from the same pinned dictionary, used only when
  // GitHub's raw CDN is temporarily unavailable. Each has a continuation.
  const verified = ['hoa hồng', 'hồng nhan', 'nhan sắc', 'học vấn'];
  return verified[require('node:crypto').randomInt(verified.length)];
}

module.exports = {
  checkMeaning, loadDictionary, parseDictionary, normalizeWord,
  pickStartingPhrase, randomStartingPhrase, hasAvailableContinuation
};
