import { useState } from 'react';
import type { QuestionPrompt } from '@ando/protocol';
import { age } from '../../model/format.js';
import { type CardProps, useInFlight } from './PermissionCard.js';

type Question = QuestionPrompt['questions'][number];
/** One question's state: the picked labels (a single-select keeps at most one; `OTHER` picks the free text) and the free text. */
type Choice = { picked: string[]; other: string };

const OTHER = '\u0000other';
const EMPTY: Choice = { picked: [], other: '' };

/** A single-select answers its label (or the free text); a multi-select its labels in option order, the free text last. */
function answerOf(q: Question, c: Choice): string | string[] {
  const other = c.other.trim();
  if (!q.multiSelect) return c.picked[0] === OTHER ? other : (c.picked[0] ?? '');
  const labels = q.options.map((o) => o.label).filter((l) => c.picked.includes(l));
  return other === '' ? labels : [...labels, other];
}
const answered = (a: string | string[]): boolean => a.length > 0;

/**
 * A pending question above the composer: per question its header and text, the options as radios (single-select) or
 * checkboxes (`multiSelect`) with their descriptions dim, and a free-text `other` row. `Answer` (once every question
 * has an answer) sends `{ kind: 'question', answers }` keyed by the question text. The waiting colour is its left edge.
 */
export function QuestionCard({ request, now, readOnly, first, onRespond }: CardProps) {
  const questions = (request.prompt as QuestionPrompt).questions;
  const { busy, respond } = useInFlight(onRespond, request);
  const [choices, setChoices] = useState<Choice[]>(() => questions.map(() => EMPTY));
  const disabled = readOnly || busy;

  const update = (i: number, f: (c: Choice) => Choice): void => setChoices((all) => all.map((c, j) => (j === i ? f(c) : c)));
  const answers = questions.map((q, i) => answerOf(q, choices[i] ?? EMPTY));
  const ready = answers.every(answered);
  const submit = (): void => {
    if (!ready || disabled) return;
    void respond({ kind: 'question', answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i] ?? ''])) });
  };

  return (
    <div className="input-card" role="group" aria-label="question">
      <div className="input-card__head">
        <span className="state-waiting">? question</span>
        <span className="dim">· {age(request.created_at, now)} ago</span>
      </div>
      {questions.map((q, i) => {
        const choice = choices[i] ?? EMPTY;
        const name = `${request.id}-q${i}`;
        const pick = (label: string): void =>
          update(i, (c) =>
            q.multiSelect ? { ...c, picked: c.picked.includes(label) ? c.picked.filter((l) => l !== label) : [...c.picked, label] } : { ...c, picked: [label] },
          );
        return (
          <div key={q.question} className="input-card__question" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
            <div className="input-card__qhead">
              {q.header !== '' && <span className="input-card__header dim">{q.header}</span>}
              <span>{q.question}</span>
            </div>
            {q.options.map((o, k) => (
              <label key={o.label} className="input-card__option">
                <input
                  type={q.multiSelect ? 'checkbox' : 'radio'}
                  name={name}
                  data-focus={first && i === 0 && k === 0 ? 'card' : undefined}
                  disabled={disabled}
                  checked={choice.picked.includes(o.label)}
                  onChange={() => pick(o.label)}
                />
                {o.label}
                {o.description !== '' && <span className="dim">{o.description}</span>}
              </label>
            ))}
            <div className="input-card__option input-card__other">
              {q.multiSelect ? (
                <span className="dim">other</span>
              ) : (
                <label>
                  <input type="radio" name={name} disabled={disabled} checked={choice.picked[0] === OTHER} onChange={() => update(i, (c) => ({ ...c, picked: [OTHER] }))} />
                  other
                </label>
              )}
              <input
                className="field-input"
                aria-label="Other answer"
                disabled={disabled}
                value={choice.other}
                onChange={(e) => {
                  const other = e.target.value;
                  update(i, (c) => ({ other, picked: q.multiSelect ? c.picked : [OTHER] }));
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  submit();
                }}
              />
            </div>
          </div>
        );
      })}
      <div className="input-card__foot">
        <button type="button" className="btn btn--sm btn--primary" disabled={disabled || !ready} onClick={submit}>
          Answer
        </button>
      </div>
    </div>
  );
}
