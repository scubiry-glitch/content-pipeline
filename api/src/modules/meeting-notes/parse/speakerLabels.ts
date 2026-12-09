import { identifiableName } from '../review/participantLane.js';

/** Only the label itself and the aliases explicitly written in its parentheses. */
export function sourceLabelIndex(labels: string[]): (value: string) => string | undefined {
  const index = new Map<string, string | null>();
  for (const label of labels) {
    const name = identifiableName(label);
    if (!name) continue;
    const match = /^([^()]+)\(([^()]+)\)$/u.exec(name);
    for (const part of [name, ...(match ? [match[1], match[2]] : [])]) {
      const key = identifiableName(part.trim());
      if (key) index.set(key, index.has(key) && index.get(key) !== label ? null : label);
    }
  }
  return value => index.get(identifiableName(value)) || undefined;
}
