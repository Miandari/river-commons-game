// A small Markdown renderer for consent texts. It builds React elements and never HTML strings, so
// nothing in the text can run as code: HTML comments are dropped, other tags show as plain text,
// and links work only for http, https and mailto addresses.
//
// Covered: headings, paragraphs, bulleted and numbered lists, block quotes, rules, **bold**,
// *italic*, `code`, [links](https://...) and bare https:// addresses.
import { Fragment, type ReactNode } from 'react';

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const NUMBERED = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '').split('\n');
  const blocks: Block[] = [];
  let open: Block | null = null;

  const close = () => {
    if (open) blocks.push(open);
    open = null;
  };

  for (const line of lines) {
    if (!line.trim()) {
      close();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      close();
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! });
      continue;
    }
    if (RULE.test(line)) {
      close();
      blocks.push({ kind: 'rule' });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = numbered !== null;
      const text = (bullet ? bullet[1] : numbered![2])!;
      const current = open as Block | null;
      if (current?.kind === 'list' && current.ordered === ordered) current.items.push(text);
      else {
        close();
        open = { kind: 'list', ordered, start: numbered ? Number(numbered[1]) : 1, items: [text] };
      }
      continue;
    }
    const quote = QUOTE.exec(line);
    const current = open as Block | null;
    if (quote) {
      if (current?.kind === 'quote') current.text += ` ${quote[1]}`;
      else {
        close();
        open = { kind: 'quote', text: quote[1]! };
      }
      continue;
    }
    if (current?.kind === 'list' && /^\s+/.test(line)) {
      current.items[current.items.length - 1] += ` ${line.trim()}`;
    } else if (current?.kind === 'paragraph') {
      current.text += ` ${line.trim()}`;
    } else {
      close();
      open = { kind: 'paragraph', text: line.trim() };
    }
  }
  close();
  return blocks;
}

/**
 * Takes a leading level-1 heading off the text, so a screen can show it as its own title.
 * Returns the heading's words without Markdown marks, or null when the text starts otherwise.
 */
export function splitTitle(source: string): { title: string | null; body: string } {
  const clean = source.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const match = /^\s*#\s+(.+?)\s*#*\s*(?:\n|$)/.exec(clean);
  if (!match) return { title: null, body: clean };
  const title = match[1]!.replace(/[*_`]/g, '').trim();
  return { title, body: clean.slice(match[0].length) };
}

// ---------------------------------------------------------------- inline

const INLINE =
  /\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\*)|(?<![A-Za-z0-9_])_(?!\s)(.+?)(?<!\s)_(?![A-Za-z0-9_])|`([^`]+)`|\[([^\]]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)|<?(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])>?/g;

const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index;
    if (at > last) out.push(unescape(text.slice(last, at)));
    const [, strongA, strongB, emA, emB, code, linkText, href, bare] = match;
    if (strongA !== undefined || strongB !== undefined) out.push(<strong key={key++}>{renderInline((strongA ?? strongB)!)}</strong>);
    else if (emA !== undefined || emB !== undefined) out.push(<em key={key++}>{renderInline((emA ?? emB)!)}</em>);
    else if (code !== undefined) out.push(<code key={key++}>{code}</code>);
    else if (linkText !== undefined) out.push(<Fragment key={key++}>{link(href!, renderInline(linkText))}</Fragment>);
    else if (bare !== undefined) out.push(<Fragment key={key++}>{link(bare, [bare])}</Fragment>);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(unescape(text.slice(last)));
  return out;
}

function link(href: string, children: ReactNode[]): ReactNode {
  if (!SAFE_LINK.test(href)) return children;
  const external = !href.toLowerCase().startsWith('mailto:');
  return (
    <a href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {children}
      {external && <span className="visually-hidden"> (opens in a new tab)</span>}
    </a>
  );
}

function unescape(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1');
}

// ---------------------------------------------------------------- blocks

export function Markdown({ source, className = 'prose' }: { source: string; className?: string }) {
  return (
    <div className={className}>
      {parseBlocks(source).map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </div>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'heading': {
      const Tag = `h${Math.min(block.level, 4)}` as 'h1' | 'h2' | 'h3' | 'h4';
      return <Tag>{renderInline(block.text)}</Tag>;
    }
    case 'paragraph':
      return <p>{renderInline(block.text)}</p>;
    case 'list': {
      const items = block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>);
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'quote':
      return (
        <blockquote>
          <p>{renderInline(block.text)}</p>
        </blockquote>
      );
    case 'rule':
      return <hr />;
  }
}
