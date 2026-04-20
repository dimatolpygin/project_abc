export class UserVisibleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserVisibleError";
  }
}

export function toUserMessage(error: unknown): string {
  if (error instanceof UserVisibleError) {
    return error.message;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Операция завершилась с ошибкой. Попробуйте ещё раз позже.";
}
