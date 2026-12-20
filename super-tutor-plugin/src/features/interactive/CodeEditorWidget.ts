import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

import { type CodingLanguage, tokenizeCodeLine } from '@/core/coding/CodingLabModels';

const TOKEN_DECORATIONS = {
  comment: Decoration.mark({ class: 'st-tok-comment' }),
  string: Decoration.mark({ class: 'st-tok-string' }),
  keyword: Decoration.mark({ class: 'st-tok-keyword' }),
  number: Decoration.mark({ class: 'st-tok-number' }),
  builtin: Decoration.mark({ class: 'st-tok-builtin' }),
} as const;

function buildHighlightPlugin(language: CodingLanguage) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.compute(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.compute(update.view);
        }
      }
      private compute(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            for (const span of tokenizeCodeLine(line.text, language)) {
              const s = line.from + span.from;
              const e = line.from + span.to;
              if (e > s && e <= line.to) {
                builder.add(s, e, TOKEN_DECORATIONS[span.kind]);
              }
            }
            if (line.to >= to) break;
            pos = line.to + 1;
          }
        }
        return builder.finish();
      }
    },
    { decorations: instance => instance.decorations },
  );
}

export interface CodeEditorOptions {
  readonly code: string;
  readonly language: CodingLanguage;
  readonly onChange?: (code: string) => void;
  readonly onRunShortcut?: () => void;
}

/** Real CodeMirror 6 editor with lightweight multi-language syntax highlighting and Obsidian theme support. */
export class CodeEditorWidget {
  private readonly view: EditorView;
  private readonly langCompartment = new Compartment();

  constructor(parent: HTMLElement, options: CodeEditorOptions) {
    const runKeymap = keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          options.onRunShortcut?.();
          return true;
        },
      },
      indentWithTab,
      ...defaultKeymap,
      ...historyKeymap,
    ]);

    const state = EditorState.create({
      doc: options.code,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        runKeymap,
        this.langCompartment.of(buildHighlightPlugin(options.language)),
        EditorView.theme({
          '&': {
            fontSize: 'var(--font-ui-small)',
            fontFamily: 'var(--font-monospace)',
            backgroundColor: 'var(--background-primary)',
            color: 'var(--text-normal)',
            border: '1px solid var(--background-modifier-border)',
            borderRadius: 'var(--radius-s)',
            maxHeight: '340px',
          },
          '.cm-scroller': {
            overflow: 'auto',
            minHeight: '160px',
            maxHeight: '340px',
          },
          '.cm-gutters': {
            backgroundColor: 'var(--background-secondary)',
            color: 'var(--text-faint)',
            borderRight: '1px solid var(--background-modifier-border)',
          },
          '.cm-activeLine': {
            backgroundColor: 'var(--background-modifier-hover)',
          },
          '.cm-activeLineGutter': {
            backgroundColor: 'var(--background-modifier-hover)',
          },
          '.cm-cursor': {
            borderLeftColor: 'var(--text-normal)',
          },
          '.cm-content': {
            padding: '6px 0',
          },
        }),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            options.onChange?.(update.state.doc.toString());
          }
        }),
      ],
    });

    this.view = new EditorView({ state, parent });
  }

  getValue(): string {
    return this.view.state.doc.toString();
  }

  setValue(code: string): void {
    const current = this.getValue();
    if (current === code) return;
    this.view.dispatch({
      changes: { from: 0, to: current.length, insert: code },
    });
  }

  setLanguage(language: CodingLanguage): void {
    this.view.dispatch({
      effects: this.langCompartment.reconfigure(buildHighlightPlugin(language)),
    });
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    this.view.destroy();
  }
}
