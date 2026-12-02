/**
 * How every Radar run sends its answer. A run may run only `holi radar
 * <verb>` itself (`Bash(holi radar <verb>:*)`), so an answer written to a
 * file first, or sent through `$(…)`, a pipe or a heredoc, is another command
 * that waits for a permission nobody is there to give, and the run times out
 * without answering. A tidy-up with a long answer did exactly that.
 */
export const ANSWER_FORM =
  'Send it exactly in that form, as one command on its own: the JSON written out between the single quotes. Never write it to a file first, and never pass it through $(…), a pipe, a heredoc or a variable: nothing but that one command is allowed to run, and any other form waits for a permission nobody can give. Inside the JSON, write a single quote as \\u0027.'
