// Decides whether a source comment is written in French: the comments of this package are in English
// (`CONTRIBUTING.md`), and `eslint.config.js` loads this rule as an error. It does not translate nor judge the English
// of a comment.
import type { Rule } from "eslint";

/** French function words that are not common English words, matched as whole words, case ignored. */
export const FRENCH_FUNCTION_WORDS: ReadonlySet<string> = new Set([
  "le",
  "la",
  "les",
  "des",
  "une",
  "est",
  "pas",
  "pour",
  "dans",
  "qui",
  "que",
  "sur",
  "avec",
  "donc",
  "mais",
  "sont",
  "cette",
  "du",
  "aux",
  "être",
  "où",
]);

/** Starting value to calibrate: a comment with at least this many function words is French. An English comment that
 *  quotes French words is reported too, by decision: it counts until the quote is translated. */
export const FRENCH_WORD_THRESHOLD = 3;

export const FRENCH_COMMENT_RULE = "local/no-french-comment";

export function frenchWordCount(text: string): number {
  let count = 0;
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) if (FRENCH_FUNCTION_WORDS.has(word)) count += 1;
  return count;
}

type Comment = ReturnType<Rule.RuleContext["sourceCode"]["getAllComments"]>[number];

/** The comments as the rule judges them: a block alone, a `//` after code alone, and a passage of `//` lines that
 *  each hold only the comment, on consecutive lines, as one unit. */
export function commentUnits(comments: readonly Comment[], lines: readonly string[]): Comment[][] {
  const units: Comment[][] = [];
  let passage: Comment[] | undefined;
  for (const comment of comments) {
    const loc = comment.loc;
    const ownLine =
      !!loc && comment.type === "Line" && lines[loc.start.line - 1]!.slice(0, loc.start.column).trim() === "";
    const last = passage?.at(-1)?.loc;
    if (ownLine && passage && last && last.end.line + 1 === loc.start.line) passage.push(comment);
    else {
      passage = ownLine ? [comment] : undefined;
      units.push(passage ?? [comment]);
    }
  }
  return units;
}

const noFrenchComment: Rule.RuleModule = {
  meta: { type: "suggestion", schema: [], messages: { french: "Comment written in French: rewrite it in English." } },
  create(context) {
    return {
      Program() {
        const { sourceCode } = context;
        for (const unit of commentUnits(sourceCode.getAllComments(), sourceCode.lines)) {
          const loc = unit[0]!.loc;
          if (!loc || frenchWordCount(unit.map((comment) => comment.value).join("\n")) < FRENCH_WORD_THRESHOLD)
            continue;
          context.report({ loc, messageId: "french" });
        }
      },
    };
  },
};

/** The plugin that carries the rule, registered under the `local` prefix. */
export const localPlugin = { rules: { "no-french-comment": noFrenchComment } };
