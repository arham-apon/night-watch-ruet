// Stage 1: normalisation and masking.
// Quoted literals and parentheticals are masked first, so their contents (Bangla, commas, "or") never
// split a condition. Comparison and window phrases become single tokens, e.g. «cmp:gte:50000:taka:».

export class ParseError extends Error {}

export interface Normalized {
  tokens: string[];
  literals: string[];
  /** Normalised inner text of each parenthetical, by index. */
  parens: string[];
}

const UNIT = '(taka|tk|minutes?|mins?|days?|times|hours?|percent|%|seconds?)';
const NUM = '(-?\\d+)';
const KIND = '(?:an? )?(?:transfers?|mfs cash-outs?|cash-outs?|card payments?|bill payments?)';
/** ", which is …" explanation after an empty list: words up to the next comma, period or connective. */
const WHICH = "which (?:is|would be|makes it|means it's|means it is)(?: (?!and |or |then |hold |decline |approve |so )[^ ,.]+)*";
const CUR = '(?:this|the current)(?: one| event| payment| transfer| cash-out| card payment| bill payment| login| transaction)';

function normUnit(u: string | undefined): string {
  if (!u) return '';
  if (/^min/.test(u)) return 'minutes';
  if (/^day/.test(u)) return 'days';
  if (/^hour/.test(u)) return 'hours';
  if (u === 'tk') return 'taka';
  if (u === '%') return 'percent';
  if (/^second/.test(u)) return 'seconds';
  return u;
}

/** Replace a whole-token pattern (bounded by spaces) everywhere in a space-padded string. */
function rep(s: string, pattern: string, repl: string | ((...a: string[]) => string)): string {
  const re = new RegExp(`(?<= )(?:${pattern})(?= )`, 'g');
  return s.replace(re, repl as (substring: string, ...args: string[]) => string);
}

// Replacement callbacks also receive (offset, string) after the groups, so check types explicitly.
const cmpTok =
  (op: string) =>
  (...a: unknown[]): string => {
    const [, n, u1, ago, u2] = a;
    const unit = typeof u1 === 'string' ? u1 : typeof u2 === 'string' ? u2 : undefined;
    return `«cmp:${op}:${String(n)}:${normUnit(unit)}:${typeof ago === 'string' ? 'ago' : ''}»`;
  };

export function lowerAndCompound(input: string): string {
  let s = input.replace(/[–—−]/g, '-').toLowerCase();
  s = s.replace(/([,;:])/g, ' $1 ');
  s = s.replace(/\.(?=\s|$)/g, ' . ').replace(/[!?]/g, ' . ');
  s = ' ' + s.replace(/\s+/g, ' ').trim() + ' ';

  s = rep(s, 'do not', "don't");
  s = rep(s, 'does not', "doesn't");
  s = rep(s, 'did not', "didn't");
  s = rep(s, 'it is', "it's");
  s = rep(s, 'cash outs?', (m) => (m.endsWith('s') ? 'cash-outs' : 'cash-out'));
  s = rep(s, 'cashouts?', (m) => (m.endsWith('s') ? 'cash-outs' : 'cash-out'));
  s = rep(s, 'log-ins?', (m) => (m.endsWith('s') ? 'logins' : 'login'));
  s = rep(s, 'sign in', 'log in');
  s = rep(s, '(city|town|place) or (district|area|town)', (_m, a, b) => `${a}-or-${b}`);

  // Event-kind lists.
  s = rep(s, `${KIND}(?: , ${KIND}){1,2} ,? (?:or|and) ${KIND}`, '«out4»');
  s = rep(s, '(?:transfers? (?:or|and) logins?|logins? (?:or|and) transfers?)', '«tl»');
  s = rep(s, '(?:transfers? (?:or|and) (?:mfs )?cash-outs?|(?:mfs )?cash-outs? (?:or|and) transfers?)', '«tm»');

  // Missing, empty lists and empty groups. The explanatory tail (", which is always true",
  // ", which is true for a present memo", …) is optional and may run to the next comma or period.
  s = rep(s, 'is (?:missing or null|null or missing|missing|absent or null|absent)', '«ismissing»');
  const EL = 'an empty list(?: of (?:values|words|texts|strings|terms|items))?';
  s = rep(s, `(?:is|was) one of ${EL}(?: , ${WHICH})?`, '«inempty»');
  s = rep(s, `(?:is|was) (?:none|not one|not any) of ${EL}(?: , ${WHICH})?`, '«notinempty»');
  s = rep(
    s,
    `contains any of (?:these , ignoring case : )?${EL}(?: , ignoring case)?(?: , ${WHICH})?`,
    '«caempty»',
  );
  s = rep(s, `contains , ignoring case , any of ${EL}(?: , ${WHICH})?`, '«caempty»');
  s = rep(s, '(?:all|each|every one) of an empty list of conditions(?: [^,]*?)? , which is always true', '«allempty»');
  s = rep(s, 'any(?: one)? of an empty list of conditions(?: [^,]*?)? , which is never true', '«anyempty»');

  // List and inequality operators.
  s = rep(
    s,
    'contains any of (?:these|the following)(?: words| values| texts| strings| terms)? , ignoring case(?: :)?',
    '«contains»',
  );
  s = rep(s, 'contains , ignoring case , any of (?:these|the following)(?: words| values)?(?: :)?', '«contains»');
  s = rep(s, '(?:is|was) one of(?: these| the following)?(?: values)?(?: :)?', '«in»');
  s = rep(s, '(?:is|was) (?:none|not one|not any) of(?: these| the following)?(?: values)?(?: :)?', '«notin»');
  s = rep(
    s,
    "(?:is|was) not equal to|(?:is|was) something other than|(?:is|was) different from|does not equal|doesn't equal",
    '«neq»',
  );
  s = rep(s, "it's not the case that|it isn't the case that|it was not the case that", '«not»');

  // Age bands, before numeric compounds so "60 or more" next to "aged" stays an enum.
  s = rep(s, 'aged (?:between )?(\\d+) (?:to|and|-) (\\d+)', (_m, a, b) => `aged ${a}-${b}`);
  // An age band said as a value: "equals ages 26 to 35", "is the 26 to 35 age band".
  s = rep(s, '(?:ages|age|the ages of|between the ages of) (?:between )?(\\d+) (?:to|and|-|through) (\\d+)', (_m, a, b) => `${a}-${b}`);
  s = rep(s, '(?:ages|age) (?:60|sixty) (?:and over|and older|or older|or over|or above|plus|or more)', '60+');
  s = rep(s, 'aged (?:60|sixty) (?:and over|and older|or older|or over|or above|plus|or more)', 'aged 60+');

  // Numeric boundaries (RL §1.7). Order matters: "no more than" before "more than".
  s = rep(s, `${NUM}(?: ${UNIT})?(?: (ago))? or more(?: ${UNIT})?`, cmpTok('gte'));
  s = rep(s, `${NUM}(?: ${UNIT})?(?: (ago))? or (?:less|fewer)(?: ${UNIT})?`, cmpTok('lte'));
  s = rep(s, `at least ${NUM}(?: ${UNIT})?(?: (ago))?`, cmpTok('gte'));
  s = rep(s, `(?:no more than|not more than|at most) ${NUM}(?: ${UNIT})?(?: (ago))?`, cmpTok('lte'));
  s = rep(s, `(?:more|greater|higher|larger|bigger) than ${NUM}(?: ${UNIT})?(?: (ago))?`, cmpTok('gt'));
  s = rep(s, `(?:less|fewer|lower|smaller) than ${NUM}(?: ${UNIT})?(?: (ago))?`, cmpTok('lt'));
  s = rep(s, `(?:exactly|precisely) ${NUM}(?: ${UNIT})?(?: (ago))?`, cmpTok('eq'));

  // Windows and current-event inclusion.
  s = rep(
    s,
    `(?:in|during|over|within) the (?:last |past |previous )?(\\d+) minutes? (?:before|leading up to|prior to|preceding) (?:this|the current|it)(?: one| event| payment| transfer| cash-out| card payment| bill payment| login| transaction)?`,
    (_m, n) => `«win:${n}»`,
  );
  s = rep(s, '(?:in|during|over|within) the (?:last|past|previous) (\\d+) minutes?', (_m, n) => `«win:${n}»`);
  s = rep(s, `(?:, )?(?:not counting|excluding|without counting|leaving out) ${CUR}(?: itself)?`, '«exc»');
  s = rep(s, `(?:, )?(?:including|counting|together with|plus) ${CUR}(?: itself)?(?: too)?`, '«inc»');
  s = rep(s, `(?:, )?(?:with )?${CUR} (?:included|too|itself included|counted|also counts|counts too|counts)`, '«inc»');

  // A comma right before a comparator never separates two conditions.
  s = rep(
    s,
    ',(?= (?:is|are|was|were|equals|has been|comes to|totals|reaches|«cmp[^ ]*|«in»|«notin»|«neq»|«ismissing»|«contains»|«inempty»|«notinempty»|«caempty») )',
    '',
  );
  return s.replace(/\s+/g, ' ').trim();
}

export function normalizeText(text: string): Normalized {
  let s = text
    .normalize('NFC')
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”„‟]/g, '"');
  const literals: string[] = [];
  s = s.replace(/"([^"]*)"/g, (_m, inner: string) => {
    literals.push(inner);
    return ` «lit${literals.length - 1}» `;
  });
  if (s.includes('"')) throw new ParseError('unterminated quote');
  const parensRaw: string[] = [];
  let prev: string;
  do {
    prev = s;
    s = s.replace(/\(([^()]*)\)/g, (_m, inner: string) => {
      parensRaw.push(inner);
      return ` «par${parensRaw.length - 1}» `;
    });
  } while (s !== prev);
  if (/[()]/.test(s)) throw new ParseError('unbalanced parentheses');
  const norm = lowerAndCompound(s);
  return {
    tokens: norm === '' ? [] : norm.split(' '),
    literals,
    parens: parensRaw.map((p) => lowerAndCompound(p)),
  };
}

export const isLit = (t: string | undefined): boolean => !!t && /^«lit\d+»$/.test(t);
export const litIndex = (t: string): number => Number(t.slice(4, -1));
export const isPar = (t: string | undefined): boolean => !!t && /^«par\d+»$/.test(t);
export const parIndex = (t: string): number => Number(t.slice(4, -1));
export const isCmp = (t: string | undefined): boolean => !!t && t.startsWith('«cmp:');

export interface CmpTok {
  op: 'gte' | 'lte' | 'gt' | 'lt' | 'eq';
  n: number;
  unit: string;
  ago: boolean;
}
export function parseCmp(t: string): CmpTok {
  const [, op, n, unit, ago] = t.slice(1, -1).split(':') as [string, CmpTok['op'], string, string, string];
  return { op, n: Number(n), unit, ago: ago === 'ago' };
}
export const winOf = (t: string): number | undefined => (/^«win:\d+»$/.test(t) ? Number(t.slice(5, -1)) : undefined);
