/** The VPC check didn't confirm the parent. Safe to show as "we couldn't verify you". */
export class ConsentVerificationError extends Error {
  override readonly name = "ConsentVerificationError";
  constructor() {
    super("Parental consent could not be verified");
  }
}
