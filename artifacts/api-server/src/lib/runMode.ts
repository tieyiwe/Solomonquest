/**
 * Whether this is somebody's own machine or a test run. Only when it says so:
 * NODE_ENV missing, "prod" or misspelled counts as live. It used to be asked
 * the other way round (`!== "production"`), so one wrong setting on the live
 * site let any student mark their own tuition paid without paying, and showed
 * the database's own error messages.
 */
export const isDevelopment = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
