export interface CommandFailure {
  message: string;
  hint: string | null;
  code?: string | null;
}

const FALLBACK_MESSAGE = "The operation could not be completed.";

/**
 * Tauri command rejections are untyped at runtime. Normalize our structured
 * CommandError into displayable text without leaking `any`.
 */
export function describeCommandFailure(error: unknown): CommandFailure {
  if (typeof error === "string" && error.trim().length > 0) {
    return { message: error, hint: null, code: null };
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
    const code =
      typeof fields.code === "string" && fields.code.trim().length > 0
        ? fields.code
        : null;

    return { message, hint, code };
  }

  return { message: FALLBACK_MESSAGE, hint: null, code: null };
}
