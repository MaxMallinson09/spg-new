// Child-friendly, neutral words only: food, colors, nature, and everyday
// objects/places. No scary, violent, offensive, or awkward-to-dictate words.
//
// Animal names are deliberately excluded. They used to make up a large slice
// of the list ('Pig', 'Koala', 'Bunny' and 26 others) and were removed on
// request, so do not reintroduce them when topping the list up — reach for
// food, nature or object words instead.
//
// Words are chosen to survive being read aloud over the phone. Avoid exact
// homophones ('ball'/'bawl', 'bean'/'been', 'ice'/'eyes'), silent letters,
// unusual spellings, and words close enough to profanity to become awkward on
// a poor line ('beach', 'ship'). Simple to hear and write beats clever.
//
// Keep the list professionally neutral as well: avoid human descriptors,
// slang/innuendo, terms with obvious social or political baggage, and words
// that can sound childish or patronising when dictated to another person.
//
// The list is kept to words that read the same either side of the Atlantic.
// American-only terms ('candy', 'truck', 'corn', 'taco', 'bagel', 'wagon',
// 'cabin') were removed: a word the reader would never use themselves is a
// word they hesitate over when dictating it.
//
// Keep every word to 3-5 characters. Two words, three digits and a symbol
// then fit 10-14 characters without rejecting or truncating any combination.
const WORDS = [
  'Album', 'Amber', 'Apple', 'Audio', 'Badge', 'Bench', 'Bike', 'Boat',
  'Book', 'Boot', 'Brick', 'Brush', 'Bus', 'Cable', 'Card',
  'Cave', 'Chair', 'Cloud', 'Coin', 'Cube',
  'Desk', 'Door', 'Dust', 'Earth',
  'Fan', 'Farm', 'Field', 'Film', 'Flag', 'Fruit',
  'Game', 'Gift', 'Glass', 'Glove', 'Gold', 'Green', 'Hat',
  'Hill', 'Home', 'Honey', 'House', 'Jet', 'Kit',
  'Lake', 'Land', 'Lava', 'Leaf', 'Lemon', 'Log',
  'Mango', 'Map', 'Moon', 'Motor', 'Note', 'Ocean',
  'Onion', 'Paint', 'Paper', 'Park', 'Pasta', 'Pen',
  'Piano', 'Pink', 'Pizza', 'Plant', 'Plate', 'Pond',
  'Rice', 'River', 'Robot', 'Rock', 'Room',
  'Sand', 'Shelf', 'Sink', 'Slide', 'Snow', 'Soup',
  'Star', 'Sugar', 'Table', 'Tent', 'Tile', 'Toast',
  'Town', 'Train', 'Tree', 'Video', 'Watch', 'Wire',
  'Zone',
]

// Symbols that are unambiguous when spoken aloud. '$', '%', '&' and '#' were
// dropped because 'dollar sign' / 'percent' / 'ampersand' / 'hash' get
// misheard or mis-typed more often than they are worth ('#' also goes by
// pound, number sign and hashtag, so listeners disagree on what was said).
// '@' is deliberately excluded so generated passwords never contain it.
// Advanced mode deliberately reuses this same set rather than widening it.
const SPECIAL_CHARS = ['!', '*', '?']
const SPOKEN_SYMBOLS = new Map([
  ['!', 'exclamation mark'],
  ['*', 'asterisk'],
  ['?', 'question mark'],
])
const SPOKEN_DIGITS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
]
const NATO_ALPHABET: Record<string, string> = {
  a: 'Alpha', b: 'Bravo', c: 'Charlie', d: 'Delta', e: 'Echo', f: 'Foxtrot',
  g: 'Golf', h: 'Hotel', i: 'India', j: 'Juliet', k: 'Kilo', l: 'Lima',
  m: 'Mike', n: 'November', o: 'Oscar', p: 'Papa', q: 'Quebec', r: 'Romeo',
  s: 'Sierra', t: 'Tango', u: 'Uniform', v: 'Victor', w: 'Whiskey', x: 'X-ray',
  y: 'Yankee', z: 'Zulu',
}

// Advanced mode: the user picks the length, so these only bound the slider.
// 'I' / 'l' / '1' / 'O' / '0' are kept in: advanced passwords are meant to be
// copied and pasted rather than dictated, and dropping them would cost
// entropy for a readability benefit this mode is not aiming at.
const UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
const LOWERCASE = 'abcdefghijklmnopqrstuvwxyz'.split('')
const DIGITS = '0123456789'.split('')
const ADVANCED_ALPHABET = [...UPPERCASE, ...LOWERCASE, ...DIGITS, ...SPECIAL_CHARS]

export const ADVANCED_MIN_LENGTH = 10
export const ADVANCED_MAX_LENGTH = 24
export const ADVANCED_DEFAULT_LENGTH = 16

const UINT32_RANGE = 0x100000000

/**
 * Uniform random integer in [0, maxExclusive) taken from the platform CSPRNG.
 *
 * Math.random() is not usable here: V8 implements it as xorshift128+, and its
 * internal state can be recovered from a handful of observed outputs. Since a
 * single page session hands out many passwords, that would let anyone who saw
 * one of them derive the others.
 */
function randomInt(maxExclusive: number): number {
  if (typeof crypto === 'undefined' || typeof crypto?.getRandomValues !== 'function') {
    throw new Error('Secure random number generation is unavailable.')
  }
  // Discard the short tail of the uint32 range that does not divide evenly,
  // otherwise the modulo below would favour the lowest values.
  const limit = Math.floor(UINT32_RANGE / maxExclusive) * maxExclusive
  const buffer = new Uint32Array(1)
  let value = 0
  do {
    crypto.getRandomValues(buffer)
    value = buffer[0]
  } while (value >= limit)
  return value % maxExclusive
}

function randomItem<T>(list: T[]): T {
  return list[randomInt(list.length)]
}

export type GeneratedPassword = {
  password: string
  parts?: string[]
}

export type PhoneticPart = {
  label: string
  spelled: string
}

/** Two distinct words, three random digits in either position, then a symbol. */
export function generateSimplePassword(): GeneratedPassword {
  const firstIndex = randomInt(WORDS.length)
  // Draw uniformly from the remaining words without a retry loop.
  const secondDraw = randomInt(WORDS.length - 1)
  const secondIndex = secondDraw >= firstIndex ? secondDraw + 1 : secondDraw
  const firstWord = WORDS[firstIndex]
  const secondWord = WORDS[secondIndex].toLowerCase()
  // Leading zeros count: all 1,000 three-digit strings are equally likely.
  const number = String(randomInt(1000)).padStart(3, '0')
  const numberBetweenWords = randomInt(2) === 0
  const parts = numberBetweenWords
    ? [firstWord, number, secondWord, randomItem(SPECIAL_CHARS)]
    : [firstWord, secondWord, number, randomItem(SPECIAL_CHARS)]

  // Preserve the true word boundaries for visual gaps, including when the
  // words are adjacent. The clipboard receives only the joined string.
  return { password: parts.join(''), parts }
}

/** Read the original parts in order, including any leading zeros. */
export function formatSimplePasswordReading({ password, parts }: GeneratedPassword): string | null {
  if (!parts?.[0] || parts.join('') !== password) return null

  const [firstWord, ...remainingParts] = parts
  const spokenParts = remainingParts.map((part) => {
    if (/^\d{3}$/.test(part)) {
      return Array.from(part, (digit) => SPOKEN_DIGITS[Number(digit)]).join(' ')
    }
    return SPOKEN_SYMBOLS.get(part) ?? part
  })

  return [`${firstWord} (capital ${firstWord[0]})`, ...spokenParts].join(' · ')
}

function capitalize(text: string): string {
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text
}

/** Spell each part of a Standard-mode password using the NATO phonetic alphabet. */
export function formatSimplePasswordPhonetic({ password, parts }: GeneratedPassword): PhoneticPart[] | null {
  if (!parts?.[0] || parts.join('') !== password) return null

  return parts.map((part, index) => {
    if (/^\d{3}$/.test(part)) {
      return {
        label: part,
        spelled: Array.from(part, (digit) => capitalize(SPOKEN_DIGITS[Number(digit)])).join(' · '),
      }
    }
    const symbolName = SPOKEN_SYMBOLS.get(part)
    if (symbolName) {
      return { label: part, spelled: capitalize(symbolName) }
    }
    const letters = Array.from(part, (char, charIndex) => {
      const nato = NATO_ALPHABET[char.toLowerCase()] ?? char
      return index === 0 && charIndex === 0 ? `Capital ${nato}` : nato
    })
    return { label: part, spelled: letters.join(' · ') }
  })
}

export function generatePassword(): string {
  return generateSimplePassword().password
}

/**
 * Advanced mode: `length` characters drawn from the full alphabet, with one
 * character of each class seeded up front so the result always satisfies the
 * "needs an uppercase/number/symbol" rules sites impose.
 *
 * Seeding then shuffling matters. Placing the guaranteed characters at fixed
 * positions would tell an attacker where the symbol is; the Fisher-Yates pass
 * below (also CSPRNG-driven) leaves every arrangement equally likely.
 */
export function generateAdvancedPassword(length: number): string {
  const size = Math.min(
    ADVANCED_MAX_LENGTH,
    Math.max(ADVANCED_MIN_LENGTH, Number.isFinite(length) ? Math.floor(length) : ADVANCED_DEFAULT_LENGTH),
  )

  const chars = [
    randomItem(UPPERCASE),
    randomItem(LOWERCASE),
    randomItem(DIGITS),
    randomItem(SPECIAL_CHARS),
  ]
  while (chars.length < size) {
    chars.push(randomItem(ADVANCED_ALPHABET))
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }

  return chars.join('')
}

