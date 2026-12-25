/** A refusal as a sentence: the database's rule code, which a person cannot use, left off. */
export function inWords(message: string): string {
  const words = message.replace(/^\s*KF-[A-Z]+-\d+\s*[:—-]?\s*/, '').trim();
  return words === '' ? 'That was not accepted.' : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}
