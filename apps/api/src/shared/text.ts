/** "1 dia" / "3 dias": count with the right Portuguese form. */
export const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
