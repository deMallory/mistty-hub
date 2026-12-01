/**
 * The refusal vocabulary shared by the decision module that produces a
 * refusal and the wording table that turns it into text.
 */

/** Why a call is refused; the wording table holds one named line per member. */
export type Reason = 'guarded' | 'secret' | 'marker' | 'no edit' | 'root cause' | 'write gate' | 'plan' | 'tests';

/**
 * The refusal as a value. mode is the mode a wording names, when it names
 * one; text carries the pre-formatted marker refusal for 'marker'.
 */
export interface Refusal {
  reason: Reason;
  mode: string;
  text: string;
}
