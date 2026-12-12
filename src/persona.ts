// Instantiate an editable Markdown persona from declarative, reusable random fills.
import { randomInt } from 'node:crypto';
import { record } from './core/cache.ts';

/** A fill is a list, or lists selected by another fill (for example, clothing by gender). */
export type Fill = string[] | { by: string; choices: Record<string, string[]> };
export type Fills = Record<string, Fill>;
const KEY = /^[A-Za-z][A-Za-z0-9_]*$/;

/** Validate the user's fills.json before writing any new profile. No code or expressions are executed. */
export function readFills(value: unknown): Fills {
  if (!record(value)) throw new Error('fills.json must be an object of named generators.');
  const list = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(item => typeof item === 'string' && item.length > 0);
  for (const [key, fill] of Object.entries(value)) {
    if (!KEY.test(key)) throw new Error(`Invalid fill name: ${key}.`);
    if (list(fill)) continue;
    if (!record(fill) || typeof fill.by !== 'string' || !KEY.test(fill.by) || !record(fill.choices)
      || !Object.keys(fill.choices).length || !Object.values(fill.choices).every(list))
      throw new Error(`Invalid fill ${key}: use a nonempty string list, or { by, choices: { value: [strings] } }.`);
  }
  return value as Fills;
}

/** Draw each named fill once; repeated/nested placeholders reuse it. Unknown names and cycles stop creation. */
export function renderPersona(template: string, fills: Fills, identity: Record<string, string>): string {
  const chosen = new Map(Object.entries(identity)), visiting = new Set<string>();
  for (const key of Object.keys(fills)) if (chosen.has(key)) throw new Error(`Fill ${key} is reserved for profile identity.`);
  const expand = (text: string): string => text.replace(/{{\s*([A-Za-z][A-Za-z0-9_]*)\s*}}/g, (_match, key: string) => draw(key));
  const draw = (key: string): string => {
    const saved = chosen.get(key);
    if (saved !== undefined) return saved;
    if (visiting.has(key)) throw new Error(`Circular persona fill: ${[...visiting, key].join(' → ')}.`);
    if (!Object.hasOwn(fills, key)) throw new Error(`Unknown persona fill: ${key}. Add it to fills.json.`);
    const fill = fills[key];
    visiting.add(key);
    const options = Array.isArray(fill) ? fill : fill.choices[draw(fill.by)];
    if (!options) throw new Error(`Fill ${key} has no choices for ${Array.isArray(fill) ? key : fill.by}.`);
    const value = expand(options[randomInt(options.length)]);
    visiting.delete(key); chosen.set(key, value);
    return value;
  };
  const text = expand(template);
  if (/{{|}}/.test(text)) throw new Error('Malformed persona placeholder: use {{fillName}}.');
  return text;
}
