import { type ComponentPropsWithoutRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { splitFrontmatter } from "./frontmatter";

interface MarkdownViewProps {
  text: string;
}

function PreBlock({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const [copied, setCopied] = useState(false);

  function copyCode() {
    const raw =
      typeof children === "object" &&
      children !== null &&
      "props" in children &&
      typeof (children as { props?: { children?: unknown } }).props?.children === "string"
        ? ((children as { props: { children: string } }).props.children ?? "")
        : "";
    if (!raw) {
      return;
    }
    void navigator.clipboard?.writeText(raw.replace(/\n$/, "")).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  }

  return (
    <div className="relative my-2">
      <button
        type="button"
        onClick={copyCode}
        className="absolute top-1.5 right-1.5 border border-line bg-bg px-1.5 py-0.5 text-[11px] text-dim hover:bg-fg hover:text-bg"
      >
        {copied ? "COPIED" : "COPY"}
      </button>
      <pre {...props}>{children}</pre>
    </div>
  );
}

/**
 * Safe WebTUI / Monospace Web Markdown preview.
 * YAML frontmatter is rendered as a structured metadata table above the body.
 */
export function MarkdownView({ text }: MarkdownViewProps) {
  const { frontmatter, body } = splitFrontmatter(text);

  return (
    <div className="space-y-3">
      {frontmatter.length > 0 && (
        <table className="w-full border-collapse border border-line text-xs">
          <thead>
            <tr className="border-b border-line bg-raised text-left text-dim">
              <th scope="col" className="w-36 border-r border-line px-2 py-1 font-semibold">
                FRONTMATTER
              </th>
              <th scope="col" className="px-2 py-1 font-normal">
                VALUE
              </th>
            </tr>
          </thead>
          <tbody>
            {frontmatter.map((entry, idx) => (
              <tr key={`${entry.key}-${idx}`} className="border-b border-line last:border-b-0">
                <th scope="row" className="border-r border-line px-2 py-1 text-left align-top text-cyan font-normal">
                  {entry.key}
                </th>
                <td className="px-2 py-1 break-words text-fg">{entry.value || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {body.trim().length > 0 ? (
        <div className="md-preview">
          <Markdown remarkPlugins={[remarkGfm]} components={{ pre: PreBlock }}>
            {body}
          </Markdown>
        </div>
      ) : (
        <p className="text-xs text-dim">[--] NO MARKDOWN BODY CONTENT.</p>
      )}
    </div>
  );
}
