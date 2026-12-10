/* A field-task (KMC) link carries the whole task in its query, so it has to survive
   the sign-in page, an expired session and a visit to "/". */
// Browsers read "\\" as "/" and drop tabs and newlines, so either could turn a path
// into another site's address.
export const isLocalPath = (path) =>
  typeof path === "string" && path.startsWith("/") && !path.startsWith("//") &&
  ![...path].some((c) => c < " " || c === "\\");

export const isFieldTaskPath = (path) => {
  if (!isLocalPath(path)) return false;
  const url = new URL(path, "http://local");
  return url.pathname === "/chainage" || url.searchParams.get("mode") === "CHAINAGE";
};

/* The field-task link waiting in "?redirect=", or null. */
export const pendingFieldTask = (search) => {
  const path = new URLSearchParams(search).get("redirect");
  return isFieldTaskPath(path) ? path : null;
};

/* Where to go after being signed out on the page at pathname + search. */
export const signOutTarget = (pathname, search) => {
  const path = pathname + search;
  const task = isFieldTaskPath(path) ? path : pendingFieldTask(search);
  return task ? `/?redirect=${encodeURIComponent(task)}` : "/";
};
