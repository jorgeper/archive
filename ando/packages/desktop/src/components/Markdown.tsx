import { createContext, Fragment, useContext, type ReactNode } from 'react';
import { lexer, type Token, type Tokens } from 'marked';
import type { MarkdownStyle } from '../settings.js';

const Style = createContext<MarkdownStyle>('terminal');

/**
 * The agent's text rendered as Markdown (GFM: tables, task lists, strikethrough) into React elements. The text is
 * tokenised by `marked` and every token becomes an element here, so no HTML string is ever injected: HTML in the text
 * shows as text, a link shows as its text with the destination after it (nothing in the log navigates), and images
 * show as their alt text. Soft line breaks stay where the agent put them (`white-space: pre-wrap` on the paragraph).
 *
 * `style` (the `Markdown style` setting): `terminal` draws it like Claude Code's terminal (plain bold headings,
 * coloured code spans, a bordered table, `-` bullets, `[x]` task boxes, a link as coloured text with its destination
 * as the tooltip); `document` draws `#` before headings, code chips, a ruled table, `☑` boxes, the destination after
 * a link. The rest is CSS under `.md--terminal` / `.md--document`.
 */
export function Markdown({ text, style = 'terminal' }: { text: string; style?: MarkdownStyle }) {
  return (
    <Style.Provider value={style}>
      <div className={`md md--${style}`}>{blocks(lexer(text, { gfm: true }))}</div>
    </Style.Provider>
  );
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** Character references in the Markdown source name characters, so `&lt;` reads `<`. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED[body.toLowerCase()] ?? m;
  });
}

function blocks(tokens: readonly Token[]): ReactNode[] {
  return tokens.map((t, i) => <Fragment key={i}>{block(t)}</Fragment>);
}

function block(t: Token): ReactNode {
  switch (t.type) {
    case 'space':
      return null;
    case 'paragraph':
      return <p>{inlines((t as Tokens.Paragraph).tokens)}</p>;
    case 'heading': {
      const h = t as Tokens.Heading;
      const Tag = `h${Math.min(6, Math.max(1, h.depth))}` as 'h1';
      return <Tag>{inlines(h.tokens)}</Tag>;
    }
    case 'code': {
      const c = t as Tokens.Code;
      return (
        <pre data-lang={c.lang === undefined || c.lang === '' ? undefined : c.lang}>
          <code>{c.text}</code>
        </pre>
      );
    }
    case 'blockquote':
      return <blockquote>{blocks((t as Tokens.Blockquote).tokens)}</blockquote>;
    case 'hr':
      return <hr />;
    case 'list': {
      const l = t as Tokens.List;
      const items = l.items.map((item, i) => (
        <li key={i} className={item.task ? 'md__task' : undefined}>
          {blocks(item.tokens)}
        </li>
      ));
      return l.ordered ? <ol start={l.start === '' ? undefined : l.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'table': {
      const tb = t as Tokens.Table;
      const style = (align: Tokens.TableCell['align']) => (align === null ? undefined : { textAlign: align });
      return (
        <table>
          <thead>
            <tr>
              {tb.header.map((c, i) => (
                <th key={i} style={style(c.align)}>
                  {inlines(c.tokens)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tb.rows.map((row, r) => (
              <tr key={r}>
                {row.map((c, i) => (
                  <td key={i} style={style(c.align)}>
                    {inlines(c.tokens)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case 'html':
      return <p>{(t as Tokens.HTML).text}</p>;
    case 'def':
      return null;
    case 'checkbox':
      // A task item's box comes first among the item's block tokens.
      return <Checkbox checked={(t as Tokens.Checkbox).checked} />;
    case 'text': {
      // A tight list item's line: inline tokens when the lexer attached them, the text itself otherwise.
      const x = t as Tokens.Text;
      return x.tokens === undefined ? decodeEntities(x.text) : inlines(x.tokens);
    }
    default:
      return 'raw' in t ? decodeEntities((t as { raw: string }).raw) : null;
  }
}

function inlines(tokens: readonly Token[] | undefined): ReactNode[] {
  return (tokens ?? []).map((t, i) => <Fragment key={i}>{inline(t)}</Fragment>);
}

function inline(t: Token): ReactNode {
  switch (t.type) {
    case 'text':
      return decodeEntities((t as Tokens.Text).text);
    case 'escape':
      return (t as Tokens.Escape).text;
    case 'strong':
      return <strong>{inlines((t as Tokens.Strong).tokens)}</strong>;
    case 'em':
      return <em>{inlines((t as Tokens.Em).tokens)}</em>;
    case 'del':
      return <del>{inlines((t as Tokens.Del).tokens)}</del>;
    case 'codespan':
      return <code>{(t as Tokens.Codespan).text}</code>;
    case 'br':
      return <br />;
    case 'link':
      return <Link link={t as Tokens.Link} />;
    case 'image':
      return <span className="md__image dim">[image: {(t as Tokens.Image).text}]</span>;
    case 'checkbox':
      return <Checkbox checked={(t as Tokens.Checkbox).checked} />;
    case 'html':
      return (t as Tokens.Tag).text;
    default:
      return 'raw' in t ? decodeEntities((t as { raw: string }).raw) : null;
  }
}

function Link({ link }: { link: Tokens.Link }) {
  const style = useContext(Style);
  const label = inlines(link.tokens);
  if (style === 'terminal')
    return (
      <span className="md__link" title={link.href}>
        {label}
      </span>
    );
  return (
    <span className="md__link">
      {label}
      {link.text !== link.href && <span className="md__href dim"> ({link.href})</span>}
    </span>
  );
}

function Checkbox({ checked }: { checked: boolean }) {
  const style = useContext(Style);
  const box = style === 'terminal' ? (checked ? '[x]' : '[ ]') : checked ? '☑' : '☐';
  return <span className="md__checkbox">{box} </span>;
}
