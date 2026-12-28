'use strict';

class UserError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code;
  }
}

// Control, zero-width and text-direction characters can disguise or scramble a name on screen.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu;

function text(value, label, { max, required = true }) {
  if (typeof value !== 'string') throw new UserError(`Polje „${label}“ nedostaje.`);
  if (value.length > max * 4) throw new UserError(`Polje „${label}“ je predugačko.`);
  // Cap stacked accents so a name can't spill over the rest of the screen.
  const clean = value.normalize('NFC').replace(UNSAFE, ' ')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
  if (required && !clean) throw new UserError(`Polje „${label}“ ne smije biti prazno.`);
  if ([...clean].length > max) throw new UserError(`Polje „${label}“ može imati najviše ${max} znakova.`);
  return clean;
}

function int(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new UserError(`Polje „${label}“ mora biti cijeli broj od ${min} do ${max}.`);
  }
  return value;
}

function oneOf(value, label, options) {
  if (!options.includes(value)) throw new UserError(`Polje „${label}“ nije ispravno.`);
  return value;
}

function bool(value, label) {
  if (typeof value !== 'boolean') throw new UserError(`Polje „${label}“ nije ispravno.`);
  return value;
}

module.exports = { UserError, text, int, oneOf, bool };
