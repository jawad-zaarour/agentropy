import { Check, Copy } from "lucide-react";
import { type ComponentPropsWithoutRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { splitFrontmatter } from "./frontmatter";

interface MarkdownViewProps {
  text: string;
}

/** The text of a fenced code block, as react-markdown hands it to `<pre>`. */
function codeText(children: unknown): string {
  if (typeof children === "object" && children !== null && "props" in children) {
    const inner = (children as { props?: { children?: unknown } }).props?.children;
    return typeof inner === "string" ? inner : "";
  }
  return "";
}

function PreBlock({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const [copied, setCopied] = useState(false);
  const raw = codeText(children);

  function copyCode() {
    void navigator.clipboard?.writeText(raw.replace(/\n$/, "")).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  }

  return (
    <div className="group relative my-3">
      {raw && (
        <button
          type="button"
          onClick={copyCode}
          aria-label={copied ? "Copied" : "Copy code"}
          title={copied ? "Copied" : "Copy code"}
          className="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-md border border-line bg-surface text-dim opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100"
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
        </button>
      )}
      <pre {...props}>{children}</pre>
    </div>
  );
}

/**
 * A safe Markdown preview. YAML frontmatter is shown as a properties block
 * above the body instead of as raw text.
 */
export default function MarkdownView({ text }: MarkdownViewProps) {
  const { frontmatter, body } = splitFrontmatter(text);

  return (
    <div className="space-y-4">
      {frontmatter.length > 0 && (
        <dl
          aria-label="Frontmatter"
          className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg border border-line bg-raised/60 px-3 py-2.5 text-xs"
        >
          {frontmatter.map((entry, index) => (
            <div key={`${entry.key}-${index}`} className="contents">
              <dt className="text-accent">{entry.key}</dt>
              <dd className="min-w-0 break-words">{entry.value || "—"}</dd>
            </div>
          ))}
        </dl>
      )}

      {body.trim().length > 0 ? (
        <div className="md-preview">
          <Markdown remarkPlugins={[remarkGfm]} components={{ pre: PreBlock }}>
            {body}
          </Markdown>
        </div>
      ) : (
        <p className="text-xs text-dim">This file has no text after its frontmatter.</p>
      )}
    </div>
  );
}
