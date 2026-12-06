import {isolateHistory} from '@codemirror/commands';
import {ChangeSet, StateField, Transaction} from '@codemirror/state';
import type {EditorState} from '@codemirror/state';
import {Decoration, EditorView, hoverTooltip} from '@codemirror/view';
import {punctuationWarnings} from '../core/punctuation.ts';
import type {SpacingWarning} from '../core/ascii-spacing.ts';
import type {PunctuationWarning} from '../core/punctuation.ts';
import {t} from './language.ts';

const mark = Decoration.mark({class: 'punctuation-warning'});

export function punctuationMessage(warning: PunctuationWarning) {
  const replacement = warning.replacement === ' ' ? t('ASCII space') : warning.replacement;
  return warning.character === '　'
    ? t('Full-width space in English dialogue. Suggested replacement: {replacement}', {replacement})
    : t('Full-width punctuation “{character}” in English dialogue. Suggested replacement: {replacement}',
      {character: warning.character, replacement});
}

export function punctuationExtension(file: string, id: string) {
  function read(state: EditorState) {
    const warnings = punctuationWarnings(file, id, state.doc.toString());
    return {warnings, marks: Decoration.set(warnings.map(({from, to}) => mark.range(from, to)))};
  }
  return StateField.define({
    create: read,
    update(value, transaction) {return transaction.docChanged ? read(transaction.state) : value;},
    provide: field => EditorView.decorations.from(field, value => value.marks),
  });
}

export function punctuationFix(state: EditorState, warnings: readonly PunctuationWarning[]) {
  const spaces = new Set<number>();
  const changes = warnings.flatMap(warning => {
    const fix = warning.fix;
    if (!fix || state.sliceDoc(fix.from, fix.to) !== warning.character) return [];
    if (fix.space) spaces.add(fix.space.at);
    return [{from: fix.from, to: fix.to, insert: fix.text}];
  });
  if (!changes.length) return;
  const insertions = [...spaces].map(from => ({from, to: from, insert: ' '}));
  // Only the added spaces move existing offsets. Mapping through those alone keeps a selection
  // attached to the same text even when a replacement and an insertion share its boundary.
  const selection = state.selection.map(ChangeSet.of(insertions, state.doc.length));
  const edits = [...changes, ...insertions].sort((a, b) => a.from - b.from || a.to - b.to);
  return state.update({changes: edits, selection,
    annotations: [Transaction.userEvent.of('input.fix-punctuation'), isolateHistory.of('full')]});
}

export function applyPunctuationFix(view: EditorView, warnings: readonly PunctuationWarning[]) {
  if (view.composing || view.compositionStarted) return;
  const transaction = punctuationFix(view.state, warnings);
  if (!transaction) return;
  view.dispatch(transaction);
  view.focus();
}

export function applySpacingFix(view: EditorView, warning: SpacingWarning) {
  if (!warning.fix || view.composing || view.compositionStarted) return;
  const {from, to, text} = warning.fix;
  view.dispatch({changes: {from, to, insert: text},
    annotations: [Transaction.userEvent.of('input.fix-punctuation-spacing'), isolateHistory.of('full')]});
}

export function punctuationHover(field: ReturnType<typeof punctuationExtension>) {
  return hoverTooltip((view, pos, side) => {
    const warning = view.state.field(field).warnings.find(({from, to}) => side < 0 ? from < pos && pos <= to : from <= pos && pos < to);
    if (!warning) return null;
    return {
      pos: warning.from, end: warning.to, above: true,
      create() {
        const doc = view.dom.ownerDocument;
        const dom = doc.createElement('div');
        dom.className = 'punctuation-tooltip';
        dom.textContent = punctuationMessage(warning);
        if (warning.fix?.space) {
          const note = dom.appendChild(doc.createElement('small'));
          note.textContent = t(warning.fix.space.side === 'before'
            ? 'Insert one space before the punctuation.' : 'Insert one space after the punctuation.');
        }
        if (warning.fix) {
          const button = doc.createElement('button');
          button.type = 'button';
          button.className = 'button small';
          button.textContent = t('Replace punctuation');
          button.addEventListener('click', () => {
            if (view.state.field(field, false)?.warnings.includes(warning)) applyPunctuationFix(view, [warning]);
          });
          dom.append(button);
        } else {
          const note = dom.appendChild(doc.createElement('small'));
          note.textContent = t('Replacing this bracket could create or change a portrait command.');
        }
        return {dom};
      },
    };
  }, {hideOnChange: true});
}
