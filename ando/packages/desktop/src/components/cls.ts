/** Joins the truthy class names. */
export const cls = (...names: Array<string | false | null | undefined>): string => names.filter(Boolean).join(' ');
