/**
 * Plural labels for record-type titles, for headings and links that name many records.
 *
 * The registry stores one singular title per type (`registry.object_type.title`: "Artifact",
 * "Person", "Initiative or Project"). Read as a heading over 2,009 records, "Artifact (2,009)"
 * and "Show more artifact" are wrong English. This is English-only and rule-based: regular
 * endings, a short list of irregular and uncountable words, and both halves of "X or Y". It
 * does NOT know every English noun; a title it gets wrong is fixed by adding the word to
 * `IRREGULAR`, and the test pins every title the ontology ships today.
 */

const IRREGULAR: Readonly<Record<string, string>> = {
  person: 'people',
  equipment: 'equipment',
  evidence: 'evidence',
  information: 'information',
  data: 'data',
  child: 'children',
  analysis: 'analyses',
  criterion: 'criteria',
};

function pluralWord(word: string): string {
  const lower = word.toLowerCase();
  const irregular = IRREGULAR[lower];
  if (irregular !== undefined) {
    // Keep the original's leading capital.
    return word[0] === word[0]?.toUpperCase()
      ? irregular[0]!.toUpperCase() + irregular.slice(1)
      : irregular;
  }
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
  return `${word}s`;
}

/** "Artifact" → "Artifacts"; "Initiative or Project" → "Initiatives or Projects". */
export function pluralTitle(title: string): string {
  return title
    .split(' or ')
    .map((part) => {
      const words = part.split(' ');
      const last = words.length - 1;
      if (last < 0 || words[last] === '') return part;
      words[last] = pluralWord(words[last]!);
      return words.join(' ');
    })
    .join(' or ');
}

/**
 * For use mid-sentence ("Show more artifacts"): lower-case, except words written in capitals
 * (an acronym such as "ML" stays "ML").
 */
export function inSentence(title: string): string {
  return title
    .split(' ')
    .map((word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()))
    .join(' ');
}
