import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Tooltip } from "./Tooltip";

interface MarkdownProps {
  content: string;
  className?: string;
  inert?: boolean;
}

export function Markdown({ content, className, inert }: MarkdownProps) {
  if (!content) {
    return null;
  }

  return (
    <div className={className ? `markdown ${className}` : "markdown"}>
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          ...(inert ? { img: ({ alt }: { alt?: string }) => <>{alt}</> } : {}),
          a: ({ href, children }) => inert ? <>{children}</> : (
            <Tooltip content={href}>
              <a href={href}>{children}</a>
            </Tooltip>
          ),
          // Keep code blocks selectable; avoid nested pre/code style fights.
          pre: ({ children }) => <pre className="md-pre">{children}</pre>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
