/** Ando's brand gradient (teal, indigo, orchid): same constant as the CLI wordmark. */
export const BRAND_COLORS = ['#2dd4bf', '#818cf8', '#e879f9'] as const;

const [a, b, c] = BRAND_COLORS;

/** The gradient repeated once so a 200% background can slide seamlessly (the moving ribbon). */
export const BRAND_GRADIENT = `linear-gradient(90deg, ${a}, ${b}, ${c}, ${a}, ${b}, ${c}, ${a})`;
