# @kf/work-post

Pure parser for the work-item post grammar, shared by the CLI, the MCP tools and the web quick-add.
`parsePost(text, { defaultListKey? })` returns one entry per non-blank line (with `line` and `raw`):
`open`, `update` or `error`. `formatOperation` prints a parsed line canonically; `HELP_TEXT` is the
cheat sheet every surface shows. Nothing is guessed: an ambiguous line is an `error` with a plain
sentence, and the other lines still parse.

It also holds the work-items HTTP contract as types (`contract.ts`: `WorkListsResponse`,
`WorkItemsResponse`, `WorkItemDetail`, `PostResponse`, `WorkListReport`) and the short text every
text surface prints for it (`format.ts`: `formatItemLine`, `formatListLine`, `formatItemDetail`,
`formatPostResults`), so `kf items` and the MCP tools print the same lines. One line per item, no
UUIDs: an agent pays for every token it reads.

`duplicates.ts` decides whether an item may repeat an open one (a shared part.pin from the `at:`
values, or titles whose words overlap by Jaccard ≥ 0.6) and words the warning a post answer carries,
with the one line that merges them (`SOMA-20 dup SOMA-18`, newer into older). It never refuses.

## Decisions

- Lines starting with `#` are comments. A leading `- `, `* ` or `• ` bullet is ignored.
- A line whose first word is `KEY-N` (key: 2-10 uppercase letters or digits, starting with a letter) or a
  bare number updates that item. A bare number needs `defaultListKey` and is returned with it filled in.
  A KEY-shaped word with a bad key (too long, one letter) is an error, never a title. Any other line is a
  new item, so "Rev 2 board" is a title and a title cannot start with `KEY-N` or a number.
- Verbs are case-insensitive, the colon is optional (`close verified` works), `won't fix` is `wontfix`.
  `close`, `closed` and `done` give op `close`; `fixed` gives op `fixed`; both mean the item was fixed.
- `close`, `fixed`, `wontfix`, `withdraw`, `reopen`, `note` and `ev` take the rest of the line and must
  not be empty. `at:` (also `loc`, `location`) runs to the next `@name`, `<verb>:`, `cat X` or `dup KEY-N`.
- One line holds at most one outcome (close/fixed/wontfix/dup/withdraw/reopen) and each other verb once.
- `@name` is kept raw, without the `@` and without trailing punctuation. `a@b` is not an assignee.
  A name may be several words: it runs from the `@` to the next `@word`, verb (with or without its
  colon), `cat X` or `dup KEY-N`, or the end of the line, so `@Pauline Besson at: U55` names Pauline
  Besson. More than 4 words is an error. `@me` is always one word.
- New item: `[A|B|C] title [@person] [at: place] [ev: evidence]`. The category must be an uppercase letter
  followed by a space (also `A:` or `[A]`): "A thing" is category A, "Amp" and "a thing" are titles.
  `@person`, `at:` and `ev:` come after the title; other text after them is an error.
