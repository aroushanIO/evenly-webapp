/** An error whose message is safe and friendly enough to show the person. */
export class UserError extends Error {}

export class NotAllowedError extends UserError {
  constructor(message = "You don't have access to that") {
    super(message);
  }
}
