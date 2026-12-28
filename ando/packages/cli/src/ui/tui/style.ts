import type { TextProps } from 'ink';

/** Ink style props only when colour is on, so `--no-color` renders with zero ANSI codes. */
export const paint = (color: boolean, props: TextProps): TextProps => (color ? props : {});
