// Prints an error at most once per `everyMs`. For failures that repeat on every request
// (e.g. audit log on a full disk), where one line per request would flood the PM2 log.
let lastPrinted = 0;

export function logThrottled(message, everyMs = 60_000, now = Date.now()) {
  if (now - lastPrinted < everyMs) return false;
  lastPrinted = now;
  console.error(message);
  return true;
}
