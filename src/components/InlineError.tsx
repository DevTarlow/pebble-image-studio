import type { CommandFailure } from "../lib/errors";

export function InlineError({
  failure,
  onRetry,
}: {
  failure: CommandFailure;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="mt-4 rounded-2xl border border-red-200/80 bg-red-50/70 p-4"
    >
      <p className="text-sm font-medium text-red-900">{failure.message}</p>
      {failure.hint !== null && (
        <p className="mt-1 text-xs leading-5 text-red-800/80">{failure.hint}</p>
      )}
      {onRetry !== undefined && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2.5 rounded-full text-xs font-medium text-red-900 underline decoration-red-300 underline-offset-4 transition-colors hover:text-red-950 hover:decoration-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
        >
          Try again
        </button>
      )}
    </div>
  );
}
