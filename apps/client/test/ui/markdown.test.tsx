// Consent texts are Markdown; nothing in them may run as code.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown, parseBlocks, splitTitle } from '../../src/ui/Markdown.js';

describe('the Markdown renderer', () => {
  it('renders headings, paragraphs, lists, bold, italic and code', () => {
    const { container } = render(
      <Markdown source={'## What you do\n\nRead **short** rules\nand *answer* a `quiz`.\n\n- one\n- two\n  more\n\n3. third\n4. fourth\n\n> a quote\n\n---'} />,
    );
    expect(container.querySelector('h2')?.textContent).toBe('What you do');
    expect(container.querySelector('p')?.innerHTML).toBe('Read <strong>short</strong> rules and <em>answer</em> a <code>quiz</code>.');
    expect([...container.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['one', 'two more']);
    expect(container.querySelector('ol')?.getAttribute('start')).toBe('3');
    expect(container.querySelector('blockquote')?.textContent).toBe('a quote');
    expect(container.querySelector('hr')).toBeTruthy();
  });

  it('drops comments and shows any HTML as plain text', () => {
    const { container } = render(<Markdown source={'<!-- note for the researcher -->\n<script>alert(1)</script> <img src=x onerror=alert(1)>'} />);
    expect(container.querySelector('script, img')).toBeNull();
    expect(container.textContent).toBe('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(container.textContent).not.toContain('note for the researcher');
  });

  it('links only to web and mail addresses, and says when a link opens a new tab', () => {
    const { container } = render(<Markdown source={'[ethics](https://example.org/ethics), [mail](mailto:a@b.org), [bad](javascript:alert(1)) and https://example.org/more.'} />);
    const links = [...container.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.org/ethics', 'mailto:a@b.org', 'https://example.org/more']);
    expect(links[0]!.getAttribute('target')).toBe('_blank');
    expect(links[0]!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[0]!.textContent).toBe('ethics (opens in a new tab)');
    expect(links[1]!.getAttribute('target')).toBeNull();
    expect(container.textContent).toContain('bad and');
    expect(container.innerHTML).not.toContain('javascript');
  });

  it('leaves snake_case words alone', () => {
    expect(parseBlocks('the others_cleaned column')).toEqual([{ kind: 'paragraph', text: 'the others_cleaned column' }]);
    const { container } = render(<Markdown source="the others_cleaned column" />);
    expect(container.querySelector('em')).toBeNull();
  });

  it('takes a leading heading off as the title', () => {
    const split = splitTitle('<!-- x -->\n\n# Consent to *take* part\n\nBody.');
    expect(split.title).toBe('Consent to take part');
    expect(split.body.trim()).toBe('Body.');
    expect(splitTitle('Body only.')).toEqual({ title: null, body: 'Body only.' });
  });
});
