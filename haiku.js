// haiku.js — Haiku passphrase generator
//
// Algorithm overview
// ──────────────────
// 1. A haiku has three lines with syllable counts 5 / 7 / 5.
// 2. Each line is built from a "pattern" — a sequence of
//    (part-of-speech, syllable-count) slots whose syllables sum to the
//    line target.  Several grammar-plausible patterns are defined below.
// 3. A pattern is chosen at random for each line; then words are chosen
//    at random from the matching buckets in WORDLIST (wordlist.js).
// 4. Window.crypto.getRandomValues() is used for all random selection,
//    so the source of randomness is the browser's CSPRNG.
//
// Auditing checklist
// ──────────────────
// • Entropy:  each slot contributes floor(log2(bucket.length)) bits.
//   Run estimateEntropy() in the browser console to see the current value.
// • No network requests are made during generation; everything runs locally.
// • No cookies, localStorage, or external tracking.
// • The word list (wordlist.js) is a plain JS object — grep it for content.
//
// Part-of-speech abbreviations used throughout
// ─────────────────────────────────────────────
//   n   = noun
//   v   = verb  (present-tense or present-participle form preferred)
//   adj = adjective
//   adv = adverb

"use strict";

// ═══════════════════════════════════════════════════════════════════════════
// § 1.  CRYPTOGRAPHIC RANDOM INTEGER
// ═══════════════════════════════════════════════════════════════════════════

// Return a cryptographically random integer in [0, max).
// Uses rejection sampling to avoid modulo bias.
function cryptoRandInt(max) {
  if (max <= 0) throw new RangeError("max must be positive");
  if (max === 1) return 0;

  // Find the smallest power-of-2 mask that covers [0, max)
  let mask = 1;
  while (mask < max) mask = (mask << 1) | 1;

  const buf = new Uint32Array(1);
  let value;
  do {
    window.crypto.getRandomValues(buf);
    value = buf[0] & mask;
  } while (value >= max);
  return value;
}

// Pick a uniformly random element from an array using the CSPRNG.
function cryptoPick(arr) {
  if (!arr || arr.length === 0) return null;
  return arr[cryptoRandInt(arr.length)];
}

// Pick a random element from an array, excluding a set of values already
// used.  Falls back to allowing duplicates if the bucket is too small.
function cryptoPickExcluding(arr, excluded) {
  if (!arr || arr.length === 0) return null;
  const candidates = arr.filter(w => !excluded.has(w));
  if (candidates.length === 0) return cryptoPick(arr); // allow duplicate
  return cryptoPick(candidates);
}


// ═══════════════════════════════════════════════════════════════════════════
// § 2.  LINE TEMPLATES
// ═══════════════════════════════════════════════════════════════════════════
//
// Each template is an array of slots: [ [pos, syllables], ... ]
// Syllable counts within a template must sum to the line target (5 or 7).
//
// Grammar notes:
//   • Haiku are traditionally fragmentary; complete sentences are not
//     required.  Noun phrases, participial phrases, and subject-verb
//     pairs are all natural.
//   • Present-participle verbs (-ing) are preferred because they read as
//     ongoing action and work both as verbs and as adjectives.

const TEMPLATES_5 = [
  // ── 2+3 ──────────────────────────────────────────────────────────
  // adj  noun       e.g. "silent morning"
  { id: "A", slots: [["adj", 2], ["n", 3]] },

  // ── 3+2 ──────────────────────────────────────────────────────────
  // adj  noun       e.g. "wandering river"
  { id: "B", slots: [["adj", 3], ["n", 2]] },

  // ── 2+3 ──────────────────────────────────────────────────────────
  // noun  verb      e.g. "river shimmering"
  { id: "C", slots: [["n", 2], ["v", 3]] },

  // ── 3+2 ──────────────────────────────────────────────────────────
  // noun  verb      e.g. "butterfly rests"
  { id: "D", slots: [["n", 3], ["v", 2]] },

  // ── 2+3 ──────────────────────────────────────────────────────────
  // adv  verb       e.g. "softly echoing"
  { id: "E", slots: [["adv", 2], ["v", 3]] },

  // ── 1+1+3 ────────────────────────────────────────────────────────
  // adj  adj  noun  e.g. "cold dark morning"
  { id: "F", slots: [["adj", 1], ["adj", 1], ["n", 3]] },

  // ── 1+2+2 ────────────────────────────────────────────────────────
  // adj  adj  noun  e.g. "soft golden river"
  { id: "G", slots: [["adj", 1], ["adj", 2], ["n", 2]] },

  // ── 2+1+2 ────────────────────────────────────────────────────────
  // adj  adj  noun  e.g. "silent cold stone"
  { id: "H", slots: [["adj", 2], ["adj", 1], ["n", 2]] },

  // ── 1+1+1+2 ──────────────────────────────────────────────────────
  // adj  n  v  (extra-short words)   e.g. "blue brook flows"
  { id: "I", slots: [["adj", 1], ["n", 1], ["v", 1], ["n", 2]] },
  //   ↑ 1+1+1+2 = 5  (noun at end gives grammatical anchor)

  // ── 2+2+1 ────────────────────────────────────────────────────────
  // adj  noun  verb  e.g. "silent cloud falls"
  { id: "J", slots: [["adj", 2], ["n", 2], ["v", 1]] },
];

const TEMPLATES_7 = [
  // ── 2+2+3 ────────────────────────────────────────────────────────
  // adj  noun  verb    e.g. "silver moon shimmering"
  { id: "K", slots: [["adj", 2], ["n", 2], ["v", 3]] },

  // ── 3+2+2 ────────────────────────────────────────────────────────
  // adj  noun  verb    e.g. "wandering crow lingers"
  { id: "L", slots: [["adj", 3], ["n", 2], ["v", 2]] },

  // ── 2+3+2 ────────────────────────────────────────────────────────
  // adj  noun  verb    e.g. "silent butterfly rests"
  { id: "M", slots: [["adj", 2], ["n", 3], ["v", 2]] },

  // ── 2+2+3 ────────────────────────────────────────────────────────
  // noun  verb  adj    e.g. "river flows eternal"
  { id: "N", slots: [["n", 2], ["v", 2], ["adj", 3]] },

  // ── 2+2+3 ────────────────────────────────────────────────────────
  // adv  adj  noun    e.g. "deeply silent morning"
  { id: "O", slots: [["adv", 2], ["adj", 2], ["n", 3]] },

  // ── 1+2+2+2 ──────────────────────────────────────────────────────
  // adj  adj  noun  verb   e.g. "cold silver moon rises"
  { id: "P", slots: [["adj", 1], ["adj", 2], ["n", 2], ["v", 2]] },

  // ── 3+2+2 ────────────────────────────────────────────────────────
  // noun  adv  verb   e.g. "butterfly softly rests"
  { id: "Q", slots: [["n", 3], ["adv", 2], ["v", 2]] },

  // ── 2+2+3 ────────────────────────────────────────────────────────
  // noun  verb  adv   e.g. "river cascades slowly"
  { id: "R", slots: [["n", 2], ["v", 2], ["adv", 3]] },

  // ── 2+1+2+2 ──────────────────────────────────────────────────────
  // adj  adj  noun  verb   e.g. "golden cold stone rests"
  { id: "S", slots: [["adj", 2], ["adj", 1], ["n", 2], ["v", 2]] },

  // ── 1+2+2+2 ──────────────────────────────────────────────────────
  // adj  noun  v  adv      e.g. "pale river flows slowly"
  { id: "T", slots: [["adj", 1], ["n", 2], ["v", 2], ["adv", 2]] },
];


// ═══════════════════════════════════════════════════════════════════════════
// § 3.  WORD SELECTION
// ═══════════════════════════════════════════════════════════════════════════

// Look up the word bucket for a given (pos, syllables) slot.
// Returns null (with a console warning) if the bucket is missing or empty.
function getBucket(pos, syllables) {
  const key = `${pos}_${syllables}`;
  const bucket = WORDLIST[key];
  if (!bucket || bucket.length === 0) {
    console.warn(`[haiku] Empty bucket: ${key}`);
    return null;
  }
  return bucket;
}

// Fill all slots in a template, returning an array of words.
// Avoids same-word repetition across the whole haiku (best-effort).
function fillTemplate(template, usedWords) {
  const words = [];
  for (const [pos, syllables] of template.slots) {
    const bucket = getBucket(pos, syllables);
    if (!bucket) return null; // cannot fill this template
    const word = cryptoPickExcluding(bucket, usedWords);
    if (!word) return null;
    words.push(word);
    usedWords.add(word);
  }
  return words;
}


// ═══════════════════════════════════════════════════════════════════════════
// § 4.  HAIKU GENERATION
// ═══════════════════════════════════════════════════════════════════════════

// Generate one haiku.  Returns an object:
//   {
//     lines: [
//       { template: id, words: [...] },  // line 1 (5 syllables)
//       { template: id, words: [...] },  // line 2 (7 syllables)
//       { template: id, words: [...] },  // line 3 (5 syllables)
//     ],
//     passphrase: "word word word ..."    // all words, space-joined
//   }
// Returns null if generation fails (e.g. a required bucket is empty).
function generateHaiku() {
  const MAX_ATTEMPTS = 20;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const usedWords = new Set();
    const t1 = cryptoPick(TEMPLATES_5);
    const t2 = cryptoPick(TEMPLATES_7);
    const t3 = cryptoPick(TEMPLATES_5);

    const w1 = fillTemplate(t1, usedWords);
    const w2 = fillTemplate(t2, usedWords);
    const w3 = fillTemplate(t3, usedWords);

    if (!w1 || !w2 || !w3) continue; // retry

    return {
      lines: [
        { template: t1.id, words: w1 },
        { template: t2.id, words: w2 },
        { template: t3.id, words: w3 },
      ],
      passphrase: [...w1, ...w2, ...w3].join(" "),
    };
  }

  console.error("[haiku] Generation failed after max attempts");
  return null;
}


// ═══════════════════════════════════════════════════════════════════════════
// § 5.  ENTROPY ESTIMATE
// ═══════════════════════════════════════════════════════════════════════════

// Calculate approximate bits of entropy for the current WORDLIST.
// Averages over all (template combination, slot) possibilities.
// Call estimateEntropy() from the browser console to inspect.
function estimateEntropy() {
  // Bits contributed by choosing among 5-syllable templates
  const bitsLine1Template = Math.log2(TEMPLATES_5.length);
  const bitsLine3Template = Math.log2(TEMPLATES_5.length);
  const bitsLine2Template = Math.log2(TEMPLATES_7.length);

  // Average bits per slot across all templates
  function avgSlotBits(templates) {
    let totalBits = 0;
    let totalSlots = 0;
    for (const tmpl of templates) {
      for (const [pos, syl] of tmpl.slots) {
        const bucket = getBucket(pos, syl);
        const size = bucket ? bucket.length : 1;
        totalBits += Math.log2(Math.max(size, 1));
        totalSlots++;
      }
    }
    return totalSlots > 0 ? totalBits / totalSlots : 0;
  }

  const avgBits5 = avgSlotBits(TEMPLATES_5);
  const avgBits7 = avgSlotBits(TEMPLATES_7);

  // Sum: template choices + all slot choices (assuming avg bucket size)
  const totalBits =
    bitsLine1Template + bitsLine3Template + bitsLine2Template +
    // Approximate: use average slots per template * avg bits per slot
    (TEMPLATES_5.reduce((s, t) => s + t.slots.length, 0) / TEMPLATES_5.length) * 2 * avgBits5 +
    (TEMPLATES_7.reduce((s, t) => s + t.slots.length, 0) / TEMPLATES_7.length) * avgBits7;

  console.info(`[haiku] Estimated entropy: ~${totalBits.toFixed(1)} bits`);
  console.info(`  5-syl template count:  ${TEMPLATES_5.length}`);
  console.info(`  7-syl template count:  ${TEMPLATES_7.length}`);
  console.info(`  Avg bits per slot (5): ${avgBits5.toFixed(2)}`);
  console.info(`  Avg bits per slot (7): ${avgBits7.toFixed(2)}`);

  // Also list smallest buckets (potential entropy bottlenecks)
  const bucketSizes = [];
  for (const key of Object.keys(WORDLIST)) {
    bucketSizes.push([key, WORDLIST[key].length]);
  }
  bucketSizes.sort((a, b) => a[1] - b[1]);
  console.info("  Smallest buckets:", bucketSizes.slice(0, 5));

  return totalBits;
}


// ═══════════════════════════════════════════════════════════════════════════
// § 6.  DOM / UI
// ═══════════════════════════════════════════════════════════════════════════

function renderHaiku(haiku) {
  const display = document.getElementById("haiku-display");
  const passphraseEl = document.getElementById("passphrase-text");
  const entropyEl = document.getElementById("entropy-note");

  if (!haiku) {
    display.textContent = "(generation failed — check console)";
    return;
  }

  // Build haiku display
  display.innerHTML = "";
  for (const line of haiku.lines) {
    const lineEl = document.createElement("p");
    lineEl.className = "haiku-line";
    // Each word gets its own span for potential styling
    line.words.forEach((word, i) => {
      const span = document.createElement("span");
      span.className = "haiku-word";
      span.textContent = word;
      lineEl.appendChild(span);
      if (i < line.words.length - 1) {
        lineEl.appendChild(document.createTextNode(" "));
      }
    });
    display.appendChild(lineEl);
  }

  // Passphrase text (selectable / copyable)
  passphraseEl.textContent = haiku.passphrase;

  // Entropy note
  const wordCount = haiku.passphrase.split(" ").length;
  entropyEl.textContent =
    `${wordCount} words — roughly ${Math.round(estimateEntropy())} bits of entropy`;
}

// Copy passphrase to clipboard
function copyPassphrase() {
  const text = document.getElementById("passphrase-text").textContent;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById("copy-btn");
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = "Copy passphrase"; }, 1500);
  });
}

// Main entry point — called once DOM is ready
function init() {
  const haiku = generateHaiku();
  renderHaiku(haiku);

  document.getElementById("regen-btn").addEventListener("click", () => {
    renderHaiku(generateHaiku());
  });

  document.getElementById("copy-btn").addEventListener("click", copyPassphrase);
}

document.addEventListener("DOMContentLoaded", init);
