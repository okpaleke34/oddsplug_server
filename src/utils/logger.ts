import { createLogger, format, transports, Logger } from "winston";
import config from "../utils/config";
import path from "path";
import os from "os";

// --- Base (Global) Logger ---
const logger = createLogger({
  level: "info",
  format: format.combine(
    format.timestamp(),
    format.errors({ stack: true }),
    format.splat(),
    format.json()
  ),
  defaultMeta: { 
    service: "user-service", 
    container: process.env.HOSTNAME || os.hostname()
  },
  transports: [
    new transports.File({ filename: "./logs/error.log", level: "error" }),
    new transports.File({ filename: "./logs/combined.log" }),
  ],
});

// Add console output when not in production
if (config.env !== "production") {
  logger.add(
    new transports.Console({
      format: format.combine(format.colorize(), format.simple()),
    })
  );
}

/**
 * Creates a module-specific child logger.
 * Each module writes logs to its own file: logs/{module}.log
 */
export function moduleLogger(moduleName: string): Logger {
  const fileTransport = new transports.File({
    filename: path.join("./logs", `${moduleName}.log`),
    level: "info",
  });

  const child = logger.child({
    module: moduleName,
  });

  // Ensure file transport is added ONLY to this child
  child.add(fileTransport);

  return child;
}

export default logger;
