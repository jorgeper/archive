import { Text as InkText, type TextProps } from 'ink';
import { createContext, use } from 'react';

/** True inside a subtree drawn behind an open popup (the ui sets it only with colour on): every `Text` there fades. */
export const DimContext = createContext(false);

/**
 * Ink's `Text`, faded with `dimColor` inside a `DimContext` subtree and unchanged elsewhere. The panes that can sit
 * behind the ui's action menu use it in place of Ink's; nested colours stay dim (chalk re-opens dim inside).
 */
export function Text(props: TextProps) {
  return <InkText {...props} {...(use(DimContext) ? { dimColor: true } : {})} />;
}
