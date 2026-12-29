/**
 * What a number box holds. An empty box stays empty ("") and the server refuses
 * it: Number("") is 0, so an emptied pass mark was saved as "everybody passes".
 */
export const boxNumber = (text: string): number | "" => (text.trim() === "" ? "" : Number(text));
