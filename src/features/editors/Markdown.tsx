import { lazy, Suspense } from "react";

// The Markdown renderer is the heaviest part of the interface, and the first
// screen does not need it: it is fetched the first time something is previewed.
const MarkdownView = lazy(() => import("./MarkdownView"));

function Loading() {
  return (
    <div role="status" aria-label="Loading preview" className="space-y-2">
      <div className="skeleton h-4 w-2/5" />
      <div className="skeleton h-3 w-full" />
      <div className="skeleton h-3 w-11/12" />
      <div className="skeleton h-3 w-3/5" />
    </div>
  );
}

/** A rendered Markdown preview with its frontmatter as a properties block. */
export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<Loading />}>
      <MarkdownView text={text} />
    </Suspense>
  );
}
