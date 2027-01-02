/** Text for .ilike() that means exactly this text: "_" and "%" are wildcards there. */
export const likeExact = (text: string): string => text.replace(/[%_\\]/g, (c) => `\\${c}`);
