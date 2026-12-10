/* A field-task (KMC) link carries the whole task in its query, so it has to survive
   the sign-in page, an expired session and a visit to "/". */
export const isFieldTaskPath = (path) => {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return false;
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
