import { Component, type ErrorInfo, type ReactNode } from "react";

import { InlineError } from "./InlineError";

interface ErrorBoundaryState {
  message: string | null;
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { message: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      message:
        error instanceof Error && error.message.length > 0
          ? error.message
          : "The studio hit an unexpected rendering error.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Pebble studio render failure", error, info.componentStack);
  }

  render() {
    if (this.state.message !== null) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-[#f6f1e7] p-6 text-stone-900">
          <section className="w-full max-w-xl rounded-[28px] border border-stone-200/80 bg-[#fffdf9]/90 p-6 shadow-[0_28px_90px_-52px_rgba(62,53,44,0.5)] sm:p-10">
            <h1 className="font-serif text-3xl font-medium tracking-tight text-stone-950">
              Something went wrong.
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600">
              The studio hit an unexpected error. Your images and workspace
              are safe on disk.
            </p>
            <InlineError
              failure={{
                message: this.state.message,
                hint: "Retry, or restart Pebble if the problem continues.",
              }}
              onRetry={() => this.setState({ message: null })}
            />
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
