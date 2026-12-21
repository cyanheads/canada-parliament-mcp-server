/**
 * @fileoverview Exhaustive BMP sweeps of the normalization grammars: the bill-code and postal-code
 * separators, and the accent-, dash-, quote-, and whitespace-insensitive substring filter beside the
 * case-sensitive Greek sigma and the apostrophe variants it reads as one.
 * @module tests/fuzz/domain/normalization.test
 */
import { describe, expect, it } from 'vitest';
import {
  foldText,
  normalizeBillCode,
  normalizePostalCode,
  normalizeText,
  stripAccents,
  textMatcher,
} from '@/domain/normalization.js';

// Interleave the exhaustive sweeps so each test covers a mix of scripts within the same timeout.
const slices = Array.from({ length: 8 }, (_, index) => index);

/** Every BMP code point in a slice except lone surrogates. */
function* bmpCharacters(start: number, step: number): Generator<string> {
  for (let point = start; point <= 0xffff; point += step)
    if (point < 0xd800 || point > 0xdfff) yield String.fromCharCode(point);
}

/** Values the normalizer accepts where the stated grammar refuses them, or the reverse. */
function grammarMisses(
  slice: number,
  normalize: (value: string) => string,
  grammar: RegExp,
  shapes: (c: string) => string[],
): string[] {
  const misses: string[] = [];
  for (const c of bmpCharacters(slice, slices.length))
    for (const value of shapes(c)) {
      let accepted = true;
      try {
        normalize(value);
      } catch {
        accepted = false;
      }
      if (accepted !== grammar.test(value.trim())) misses.push(JSON.stringify(value));
    }
  return misses;
}

describe.each(slices)('identifier separators, slice %i', (slice) => {
  // Each grammar states the separator with the Unicode property: any Zs space, the hyphen-minus, U+2010–U+2015, or U+2212.
  it('accepts exactly the bill codes whose separator is a Unicode space separator or a dash', () => {
    const grammar = /^(?:[Bb][Ii][Ll][Ll]\s+)?[CcSs][\p{Zs}\-‐-―−]?[1-9]\d*[A-Za-z]?$/u;
    expect(
      grammarMisses(slice, normalizeBillCode, grammar, (c) => [
        `C${c}15`,
        `bill${c}C-15`,
        `S${c}1001A`,
        `${c}C-15${c}`,
      ]),
    ).toEqual([]);
  });
  it('accepts exactly the postal codes whose separator is a Unicode space separator or a dash', () => {
    const grammar = /^[A-Za-z][0-9][A-Za-z][\p{Zs}\-‐-―−]?[0-9][A-Za-z][0-9]$/u;
    expect(
      grammarMisses(slice, normalizePostalCode, grammar, (c) => [
        `K1A${c}0A6`,
        `${c}1A0A6`,
        `K${c}A0A6`,
        `${c}K1A0A6${c}`,
      ]),
    ).toEqual([]);
  });
});

describe('accent-, dash-, quote-, and whitespace-insensitive substring filters', () => {
  it('rejects every Unicode mark category alone or around whitespace', () => {
    for (const mark of ['\u0301', '\u093e', '\u20dd', '\u{e0100}']) {
      for (const query of [mark, `${mark}\u00a0\t${mark}`])
        expect(() => textMatcher('name', query)).toThrow('name: Expected searchable text');
      expect(textMatcher('name', `${mark}!`)('!')).toBe(true);
    }
  });

  /** The comparison every local text filter made before the fold: NFC and en-CA lowercase. */
  const queries = ['Σ', 'σ', 'ς'].map((query) => ({
    query,
    plain: normalizeText(query),
    matches: textMatcher('contains', query),
  }));

  it.each(slices)(
    'still matches every capital sigma pair the plain comparison matched in BMP slice %i',
    (slice) => {
      const misses: string[] = [];
      let accepted = 0;
      for (const c of bmpCharacters(slice, slices.length))
        for (const value of [`a${c}Σ`, `aΣ${c}b`, `a${c}Σ b`]) {
          const normalized = normalizeText(value);
          for (const { query, plain, matches } of queries) {
            if (!normalized.includes(plain)) continue;
            accepted++;
            if (!matches(value)) misses.push(JSON.stringify([value, query]));
          }
        }
      expect(misses).toEqual([]);
      expect(accepted).toBeGreaterThan(300_000 / slices.length);
    },
  );

  it('folds every BMP character as before, except that each apostrophe variant reads as a straight one', () => {
    /** The fold before every apostrophe variant read as `'`: only U+2018 and U+2019 did. */
    const previousFold = (value: string) =>
      stripAccents(value.toLocaleLowerCase('en-CA'))
        .replace(/œ/g, 'oe')
        .replace(/[‐-―−]/g, '-')
        .replace(/[‘’]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/\s+/gu, ' ');
    // U+2018, U+2019, U+201B, U+02BC, U+0060, U+00B4, U+2032, U+FF07.
    const variants = /[‘’‛ʼ`´′＇]/g;
    const misses: string[] = [];
    let changed = 0;
    for (const c of bmpCharacters(0, 1))
      for (const value of [`a${c}b`, `Σ${c}${c}Σ`]) {
        const before = previousFold(value);
        const actual = foldText(value);
        if (actual !== before.replace(variants, "'")) misses.push(JSON.stringify(value));
        if (actual !== before) changed++;
      }
    expect(misses).toEqual([]);
    expect(changed).toBeGreaterThanOrEqual(12);
  });
});
