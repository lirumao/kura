import React, { useMemo } from 'react';

interface Block {
  type: 'h1' | 'h2' | 'h3' | 'p' | 'ul' | 'code' | 'hr';
  content: string;
  items?: string[];
}

function stripFrontmatter(md: string): string {
  const clean = md.replace(/^\uFEFF/, '');
  const m = clean.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?([\s\S]*)$/);
  return m ? m[1] : clean;
}

function parseBlocks(md: string): Block[] {
  const body = stripFrontmatter(md);
  const lines = body.split(/\r?\n/);
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({ type: 'code', content: codeLines.join('\n') });
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      blocks.push({ type: 'hr', content: '' });
      i++;
      continue;
    }
    if (line.startsWith('### ')) {
      blocks.push({ type: 'h3', content: line.slice(4).trim() });
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      blocks.push({ type: 'h2', content: line.slice(3).trim() });
      i++;
      continue;
    }
    if (line.startsWith('# ')) {
      blocks.push({ type: 'h1', content: line.slice(2).trim() });
      i++;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, '').trim());
        i++;
      }
      blocks.push({ type: 'ul', content: '', items });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !/^\s*[-*+]\s+/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'p', content: para.join(' ') });
  }
  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded-[var(--radius-sm)] bg-[var(--surface)] border border-[var(--border)] text-[11.5px] font-mono text-[var(--text-primary)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--text-primary)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/** Lightweight, safe, zero-dependency Markdown renderer for SKILL.md inspection */
export function MarkdownView({ markdown }: { markdown: string }) {
  const blocks = useMemo(() => parseBlocks(markdown), [markdown]);

  if (!markdown.trim()) {
    return <p className="text-[12px] text-[var(--text-tertiary)]">暂无 SKILL.md 正文内容。</p>;
  }

  return (
    <div className="selectable space-y-2.5 text-[12.5px] leading-[1.65] text-[var(--text-secondary)]">
      {blocks.map((b, idx) => {
        if (b.type === 'h1') {
          return (
            <h3 key={idx} className="text-[14px] font-semibold text-[var(--text-primary)] pt-1">
              {renderInline(b.content)}
            </h3>
          );
        }
        if (b.type === 'h2') {
          return (
            <h4 key={idx} className="text-[13px] font-semibold text-[var(--text-primary)] pt-1">
              {renderInline(b.content)}
            </h4>
          );
        }
        if (b.type === 'h3') {
          return (
            <h5 key={idx} className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              {renderInline(b.content)}
            </h5>
          );
        }
        if (b.type === 'hr') {
          return <hr key={idx} className="border-t border-[var(--divider)] my-2" />;
        }
        if (b.type === 'code') {
          return (
            <pre
              key={idx}
              className="p-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[11.5px] font-mono text-[var(--text-primary)] overflow-x-auto leading-relaxed"
            >
              <code>{b.content}</code>
            </pre>
          );
        }
        if (b.type === 'ul') {
          return (
            <ul key={idx} className="list-disc pl-4 space-y-1">
              {b.items?.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        return <p key={idx}>{renderInline(b.content)}</p>;
      })}
    </div>
  );
}
