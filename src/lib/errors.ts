export interface CommandFailure {
  message: string;
  hint: string | null;
}

const FALLBACK_MESSAGE = "The operation could not be completed.";

/**
 * Tauri command rejections are untyped at runtime. Normalize our structured
 * CommandError into displayable text without leaking `any`.
 */
export function describeCommandFailure(error: unknown): CommandFailure {
  if (typeof error === "string" && error.trim().length > 0) {
    return { message: error, hint: null };
  }

  if (typeof error === "object" && error !== null) {
    const fields = error as Record<string, unknown>;
    const message =
      typeof fields.message === "string" && fields.message.trim().length > 0
        ? fields.message
        : FALLBACK_MESSAGE;
    const hint =
      typeof fields.hint === "string" && fields.hint.trim().length > 0
        ? fields.hint
        : null;

    return { message, hint };
  }

  return { message: FALLBACK_MESSAGE, hint: null };
}
