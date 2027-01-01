/**
 * A text with no space in it, such as a username. The request schemas check it, and the form reads
 * it here to say so in words, so the two cannot disagree.
 */
export const NO_SPACES_PATTERN = /^\S+$/;
