export class HttpError extends Error {
  constructor(status, message, details = null, code = null) {
    super(message);
    this.status = status;
    if (details !== null && details !== undefined) this.details = details;
    if (code) this.code = code;
  }
}
