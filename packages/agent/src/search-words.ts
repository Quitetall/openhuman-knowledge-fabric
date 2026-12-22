/**
 * The words of a question worth searching for: the question as typed, less the words that only
 * make it a question. "What is the status of the AV-3000 programme?" searches "AV-3000 programme".
 *
 * WHY. Lexical search keeps a record only when it holds at least half of the query's information,
 * each term weighted by how rare it is, and a term no record holds weighs the most
 * (`search.lexical_matches`, 20260926100000). The engine already drops the query language's
 * function words ("what", "is", "the", "of"), but not the words that frame a question. Measured
 * read-only on the Véracier fixture (610 records within a confidential ceiling, 2026-12-22): no
 * record holds "status", so it weighed 7.1 against 3.0 each for "av" and "-3000" and 4.0 for
 * "programme", and the question as typed matched no record at all. Without the framing words the
 * 29 records holding "AV-3000" each hold 60% of the query and match.
 *
 * WHAT IT DOES NOT DO. The list is English, and short on purpose: interrogatives, auxiliaries,
 * articles, pronouns, common prepositions, request verbs and a few nouns that frame a question
 * ("status", "latest", "update"). A question in another language reaches search as typed, apart
 * from those words, and the engine's own function-word handling. It does not stem, guess synonyms
 * or reorder anything; what remains is the person's own words, in their order. If nothing would
 * remain, the question is searched as typed.
 */

const QUESTION_WORDS: ReadonlySet<string> = new Set([
  // Interrogatives.
  'what',
  'which',
  'who',
  'whom',
  'whose',
  'when',
  'where',
  'why',
  'how',
  // Auxiliaries.
  'am',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'do',
  'does',
  'did',
  'has',
  'have',
  'had',
  'can',
  'could',
  'will',
  'would',
  'should',
  'shall',
  'may',
  'might',
  'must',
  // Articles, determiners and pronouns.
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'any',
  'some',
  'there',
  'i',
  'me',
  'my',
  'we',
  'us',
  'our',
  'you',
  'your',
  'it',
  'its',
  'they',
  'them',
  'their',
  // Prepositions and conjunctions.
  'of',
  'on',
  'in',
  'at',
  'to',
  'for',
  'with',
  'about',
  'from',
  'by',
  'regarding',
  'and',
  'or',
  // Asking.
  'please',
  'tell',
  'show',
  'give',
  'find',
  'know',
  'explain',
  'describe',
  'list',
  'let',
  // Nouns and adjectives that frame a question rather than name its subject.
  'status',
  'latest',
  'current',
  'currently',
  'update',
  'updates',
  'progress',
  'news',
]);

/** Punctuation around a word, not inside it: "AV-3000?" is "AV-3000", "“rail”" is "rail". */
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** "what's" → "what", "isn't" → "is": a contraction counts as the word it contracts. */
function base(word: string): string {
  const lower = word.toLowerCase().replace(/’/gu, "'");
  if (lower.endsWith("n't")) return lower.slice(0, -3);
  return lower.replace(/'(?:s|re|ve|ll|d|m)$/u, '');
}

/** The question without its question words; the question as typed when nothing else is left. */
export function searchWords(question: string): string {
  const typed = question.trim();
  const kept = typed
    .split(/\s+/u)
    .map((token) => token.replace(EDGES, ''))
    .filter((word) => word !== '' && !QUESTION_WORDS.has(base(word)));
  return kept.length === 0 ? typed : kept.join(' ');
}
