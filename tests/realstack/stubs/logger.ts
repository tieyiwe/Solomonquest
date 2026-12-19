import pino from "pino";
export const logger = pino({ level: process.env.LOG_LEVEL ?? "error" }, pino.destination({ dest: process.env.APP_LOG ?? 2, sync: true }));
