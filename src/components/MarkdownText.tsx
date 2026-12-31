import { Fragment, useState, type ReactNode } from 'react';
import { Copy, Check } from 'lucide-react';

/**
 * Lightweight Markdown renderer (no external dependencies).
 * Supports: fenced code blocks, inline `code`, **bold**, *italic*,
 * [links](url), and "- "/"* " bullet lists. Everything else renders as
 * plain paragraphs. All content is emitted as React text/elements, so no
 * raw HTML is ever injected.
 */

interface InlineToken {
  type: 'text' | 'bold' | 'italic' | 'code' | 'link';
  value: string;
  href?: string;
}

const INLINE_REGEX = /(\*\*[^*\n]+\*\*)|(`[^`\n]+`)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;

function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  INLINE_REGEX.lastIndex = 0;
  while ((match = INLINE_REGEX.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push({ type: 'text', value: text.slice(last, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('**')) {
      tokens.push({ type: 'bold', value: raw.slice(2, -2) });
    } else if (raw.startsWith('`')) {
      tokens.push({ type: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('*')) {
      tokens.push({ type: 'italic', value: raw.slice(1, -1) });
    } else {
      const link = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(raw);
      if (link) tokens.push({ type: 'link', value: link[1], href: link[2] });
    }
    last = match.index + raw.length;
  }
  if (last < text.length) {
    tokens.push({ type: 'text', value: text.slice(last) });
  }
  return tokens;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return tokenizeInline(text).map((token, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (token.type) {
      case 'bold':
        return <strong key={key} className="font-semibold text-white">{token.value}</strong>;
      case 'italic':
        return <em key={key}>{token.value}</em>;
      case 'code':
        return (
          <code
            key={key}
            className="px-1.5 py-0.5 rounded bg-black/50 border border-cyan-500/20 text-cyan-300 text-[0.85em] font-mono"
          >
            {token.value}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={token.href}
            target="_blank"
            rel="noreferrer"
            className="text-cyan-400 underline underline-offset-2 hover:text-cyan-300"
          >
            {token.value}
          </a>
        );
      default:
        return token.value;
    }
  });
}

const CodeBlock = ({ code, lang, blockKey }: { code: string; lang?: string; blockKey: string | number }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable (insecure context / permission) — ignore.
    }
  };

  return (
    <div key={blockKey} className="code-block">
      <div className="code-block__header">
        <span className="code-block__lang">{lang ?? 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className={`code-block__copy${copied ? ' code-block__copy--copied' : ''}`}
          aria-label={copied ? 'Copied' : 'Copy code'}
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

const MarkdownText = ({ text }: { text: string }) => {
  // Split on ``` fences: even segments are markdown, odd segments are code.
  const segments = text.split('```');
  const nodes: ReactNode[] = [];

  segments.forEach((segment, idx) => {
    if (idx % 2 === 1) {
      // Fenced code block; first line (if any) is the language tag.
      const newline = segment.indexOf('\n');
      const lang = newline === -1 ? undefined : segment.slice(0, newline).trim();
      const code = newline === -1 ? segment : segment.slice(newline + 1);
      const trimmedLang = lang && /^[a-zA-Z0-9+#_-]{1,20}$/.test(lang) ? lang : undefined;
      nodes.push(<CodeBlock key={`code-${idx}`} code={code.replace(/\n$/, '')} lang={trimmedLang} blockKey={idx} />);
      return;
    }

    const trimmed = segment.trim();
    if (!trimmed) return;

    const blocks = trimmed.split(/\n{2,}/);
    nodes.push(
      <Fragment key={`md-${idx}`}>
        {blocks.map((block, bi) => {
          const lines = block.split('\n');
          const isList = lines.every((l) => /^\s*[-*]\s+/.test(l));
          if (isList) {
            return (
              <ul key={`ul-${bi}`} className="my-2 space-y-1 list-disc pl-5 marker:text-cyan-500">
                {lines.map((line, li) => (
                  <li key={li} className="pl-1">
                    {renderInline(line.replace(/^\s*[-*]\s+/, ''), `li-${bi}-${li}`)}
                  </li>
                ))}
              </ul>
            );
          }
          const headingMatch = /^(#{1,4})\s+(.*)$/.exec(block);
          if (headingMatch) {
            const headingLevels: Record<number, 'h2' | 'h3' | 'h4' | 'h5'> = { 1: 'h2', 2: 'h3', 3: 'h4', 4: 'h5' };
            const HeadingTag = headingLevels[headingMatch[1].length];
            return (
              <HeadingTag
                key={`h-${bi}`}
                className="my-2 font-semibold text-cyan-300 tracking-wide"
              >
                {renderInline(headingMatch[2], `ht-${bi}`)}
              </HeadingTag>
            );
          }
          return (
            <p key={`p-${bi}`} className="my-1.5 leading-relaxed last:mb-0">
              {renderInline(block.replace(/\n/g, ' '), `para-${bi}`)}
            </p>
          );
        })}
      </Fragment>
    );
  });

  return <div className="markdown-body">{nodes}</div>;
};

export default MarkdownText;