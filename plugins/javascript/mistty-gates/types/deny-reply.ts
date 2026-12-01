/**
 * The reply contract shared by the envelope that builds the deny and the
 * entry that prints it.
 */

/** The deny reply the gate writes on stdout; null means the call may run. */
export interface DenyReply {
  decision: 'deny';
  reason: string;
}
