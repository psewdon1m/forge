export const typingTrainerType = 'forge.typing-trainer';
export const typingCategories = ['letters', 'words', 'phrases', 'sentences', 'punctuation', 'digits', 'symbols'] as const;
export const typingLanguages = ['ru', 'en'] as const;
export const typingCases = ['lower', 'upper'] as const;
export const customTextLimit = 8192;
export const maxPracticeMinutes = 60;

type Category = typeof typingCategories[number];
type Language = typeof typingLanguages[number];
type LetterCase = typeof typingCases[number];
export type TrainingFilters = { categories: Category[]; languages: Language[]; cases: LetterCase[] };
type TypingError = { expected: string; entered: string; count: number };
export type TypingResult = { durationMs: number; attempts: number; correctAttempts: number; correct: number; errors: TypingError[] };
export type TypingDocument = TrainingFilters & { mode: 'suggested' | 'custom'; customText: string; sound: boolean; durationMinutes?: number; lastResult?: TypingResult };

const defaults: TypingDocument = { mode: 'suggested', categories: ['words'], languages: ['en'], cases: ['lower'], customText: '', sound: false };
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeTypingText(text: string) {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]|\p{Surrogate}/gu, '').normalize('NFC');
}

function characters(text: string) {
  return Array.from(segmenter.segment(text), part => part.segment);
}

function selection<T extends string>(value: unknown, allowed: readonly T[], fallback: T[]) {
  return Array.isArray(value) ? allowed.filter(item => value.includes(item)) : fallback;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readResult(value: unknown): TypingResult | undefined {
  if (!isRecord(value)) return;
  const { durationMs, attempts, correctAttempts, correct, errors } = value;
  if (!isCount(durationMs) || !durationMs || !isCount(attempts) || !attempts ||
      !isCount(correctAttempts) || correctAttempts > attempts || !isCount(correct) || correct > correctAttempts) return;
  const validErrors = Array.isArray(errors) ? errors.filter((error): error is TypingError =>
    isRecord(error) && typeof error.expected === 'string' && typeof error.entered === 'string' &&
    isCount(error.count) && error.count > 0).slice(0, 5) : [];
  return { durationMs, attempts, correctAttempts, correct, errors: validErrors };
}

export function typingDocument(payload: string): TypingDocument {
  try {
    const value: unknown = JSON.parse(payload);
    if (isRecord(value)) return {
      mode: value.mode === 'custom' ? 'custom' : 'suggested',
      categories: selection(value.categories, typingCategories, defaults.categories),
      languages: selection(value.languages, typingLanguages, defaults.languages),
      cases: selection(value.cases, typingCases, defaults.cases),
      customText: typeof value.customText === 'string' ? normalizeTypingText(value.customText.slice(0, customTextLimit)) : '',
      sound: value.sound === true,
      durationMinutes: isCount(value.durationMinutes) && value.durationMinutes >= 1 && value.durationMinutes <= maxPracticeMinutes
        ? value.durationMinutes : undefined,
      lastResult: readResult(value.lastResult),
    };
  } catch { /* Older or incomplete payloads open with the defaults. */ }
  return defaults;
}

const alphabets: Record<Language, string> = { en: 'abcdefghijklmnopqrstuvwxyz', ru: 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя' };
const standalone = {
  punctuation: ".,:;!?()[]-'\"",
  digits: '0123456789',
  symbols: '@#$%&*+=_\\/|<>~^№',
};
type LexicalCategory = 'letters' | 'words' | 'phrases' | 'sentences';
export type TrainingCorpus = Record<Language, Record<Exclude<LexicalCategory, 'letters'>, string[]>>;
const isStandalone = (category: Category): category is keyof typeof standalone => Object.hasOwn(standalone, category);

export function suggestedCategories(filters: TrainingFilters) {
  return filters.categories.filter(category => isStandalone(category) || (filters.languages.length > 0 && filters.cases.length > 0));
}

export function shuffledDeck<T>(items: readonly T[], random: () => number) {
  let deck: T[] = [];
  let previous: T | undefined;
  return () => {
    if (!deck.length) {
      deck = [...items];
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      if (deck.length > 1 && deck.at(-1) === previous) [deck[0], deck[deck.length - 1]] = [deck[deck.length - 1], deck[0]];
    }
    const next = deck.pop()!;
    previous = next;
    return next;
  };
}

export function suggestionSource(filters: TrainingFilters, corpus: TrainingCorpus, random = Math.random) {
  const pools = suggestedCategories(filters).map(category => {
    if (isStandalone(category)) return shuffledDeck(Array.from(standalone[category]), random);
    const variants = filters.languages.flatMap(language => filters.cases.map(letterCase => {
      const words = category === 'letters' ? Array.from(alphabets[language]) : corpus[language][category];
      const next = shuffledDeck(words, random);
      return () => letterCase === 'upper' ? next().toUpperCase() : next().toLowerCase();
    }));
    const pickVariant = shuffledDeck(variants, random);
    return () => pickVariant()();
  });
  if (!pools.length) return;
  const nextCategory = shuffledDeck(pools, random);
  return () => {
    const pieces: string[] = [];
    let length = 0;
    while (length < 70) {
      const item = nextCategory()();
      pieces.push(item);
      length += item.length + 1;
    }
    return pieces.join(' ') + ' ';
  };
}

function customBlocks(text: string) {
  const blocks: string[][] = [];
  const target = characters(normalizeTypingText(text));
  let start = 0;
  while (start < target.length) {
    let end = Math.min(start + 88, target.length);
    const newline = target.indexOf('\n', start);
    if (newline >= start && newline < end) end = newline + 1;
    else if (end < target.length) {
      const space = target.lastIndexOf(' ', end - 1);
      if (space >= start + 40) end = space + 1;
    }
    blocks.push(target.slice(start, end));
    start = end;
  }
  return blocks;
}

type Block = { offset: number; target: string[]; entered: string[] };
const block = (target: string[], offset = 0): Block => ({ offset, target, entered: [] });
const advance = (previous: Block) => previous.offset + previous.target.length;
export type RibbonGlyph = { index: number; expected: string; state?: 'current' | 'correct' | 'error' };

export class TypingRun {
  private blocks: Block[];
  private index = 0;
  private attempts = 0;
  private correctAttempts = 0;
  private correct = 0;
  private errors = new Map<string, TypingError>();
  private startedAt?: number;
  private elapsedMs = 0;
  private suggest?: () => string;

  private timeLimitMs?: number;

  constructor(source: string | (() => string), timeLimitMs?: number) {
    this.timeLimitMs = timeLimitMs;
    this.suggest = typeof source === 'function' ? source : undefined;
    const targets = typeof source === 'function' ? [characters(source()), characters(source())] : customBlocks(source);
    let offset = 0;
    this.blocks = targets.map(target => {
      const next = block(target, offset);
      offset = advance(next);
      return next;
    });
  }

  get current() { return this.blocks[this.index]; }
  get next() { return this.blocks[this.index + 1]; }
  get cursor() {
    return this.current.offset + this.current.entered.length;
  }
  get ribbon(): RibbonGlyph[] {
    const cursor = this.cursor;
    const start = cursor - 24;
    const end = cursor + 80;
    let first = this.index;
    while (first > 0 && this.blocks[first].offset > start) first--;
    const glyphs: RibbonGlyph[] = [];
    for (let i = first; i < this.blocks.length && this.blocks[i].offset < end; i++) {
      const { offset, target, entered } = this.blocks[i];
      for (let j = Math.max(0, start - offset); j < target.length && offset + j < end; j++) {
        const index = offset + j;
        glyphs.push({ index, expected: target[j], state: index === cursor && i === this.index ? 'current'
          : entered[j] === undefined ? undefined : entered[j] === target[j] ? 'correct' : 'error' });
      }
    }
    return glyphs;
  }

  get complete() {
    const current = this.current;
    return !!current && current.entered.length === current.target.length && current.entered.at(-1) === current.target.at(-1);
  }
  get hasInput() { return this.attempts > 0; }

  elapsed(now: number) {
    const elapsed = this.elapsedMs + (this.startedAt === undefined ? 0 : Math.max(0, now - this.startedAt));
    return Math.min(elapsed, this.timeLimitMs ?? Infinity);
  }

  remaining(now: number) {
    return this.timeLimitMs === undefined ? undefined : this.timeLimitMs - this.elapsed(now);
  }

  pause(now: number) {
    this.elapsedMs = this.elapsed(now);
    this.startedAt = undefined;
  }

  resume(now: number) {
    if (this.hasInput) this.startedAt ??= now;
  }

  enter(input: string, now: number) {
    if (this.remaining(now) === 0) return 0;
    let accepted = 0;
    for (const entered of characters(normalizeTypingText(input))) {
      const current = this.current;
      const expected = current?.target[current.entered.length];
      if (expected === undefined) break;
      this.startedAt ??= now;
      this.attempts++;
      accepted++;
      current.entered.push(entered);
      if (entered === expected) {
        this.correct++;
        this.correctAttempts++;
      } else {
        const key = JSON.stringify([expected, entered]);
        const error = this.errors.get(key);
        if (error) error.count++;
        else if (this.errors.size < 256) {
          const short = (text: string) => {
            const points = Array.from(text);
            return points.length > 32 ? points.slice(0, 32).join('') + '…' : text;
          };
          this.errors.set(key, { expected: short(expected), entered: short(entered), count: 1 });
        }
      }
      if (entered === expected && current.entered.length === current.target.length && this.next) {
        this.index++;
        if (this.suggest && !this.next) {
          this.blocks.push(block(characters(this.suggest()), advance(this.current)));
          if (this.index > 1) {
            this.blocks.shift();
            this.index--;
          }
        }
      }
    }
    return accepted;
  }

  backspace() {
    if (!this.current?.entered.length && this.index > 0) this.index--;
    const entered = this.current?.entered.pop();
    if (entered === undefined) return false;
    if (entered === this.current.target[this.current.entered.length]) this.correct--;
    return true;
  }

  result(now: number): TypingResult {
    return {
      durationMs: Math.max(1, Math.round(this.elapsed(now))), attempts: this.attempts,
      correctAttempts: this.correctAttempts, correct: this.correct,
      errors: [...this.errors.values()].sort((a, b) => b.count - a.count).slice(0, 5),
    };
  }
}

export function typingMetrics(result: TypingResult) {
  const cpm = result.correct * 60_000 / Math.max(result.durationMs, 1000);
  return { cpm: Math.round(cpm), wpm: Math.round(cpm / 5), accuracy: Math.round(1000 * result.correctAttempts / result.attempts) / 10 };
}
