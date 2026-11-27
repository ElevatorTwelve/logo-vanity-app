export class IngestError extends Error {
  constructor(message, hint = '', status = 422) {
    super(message);
    this.name = 'IngestError';
    this.hint = hint;
    this.status = status;
  }
}
