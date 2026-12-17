import { isFieldTaskPath, pendingFieldTask, signOutTarget } from "./fieldTaskLink";

test("recognises field-task links only", () => {
  expect(isFieldTaskPath("/chainage?project_id=1")).toBe(true);
  expect(isFieldTaskPath("/dashboard?mode=CHAINAGE&project_id=1")).toBe(true);
  expect(isFieldTaskPath("/dashboard?city=kanpur")).toBe(false);
  expect(isFieldTaskPath("//evil.example/chainage")).toBe(false);
  expect(isFieldTaskPath("https://evil.example/chainage")).toBe(false);
  expect(isFieldTaskPath("/\\evil.example/chainage")).toBe(false);
  expect(isFieldTaskPath("/\\[/chainage")).toBe(false);
  expect(isFieldTaskPath("/\t/evil.example/chainage")).toBe(false);
  expect(isFieldTaskPath("/\n/[")).toBe(false);
  expect(isFieldTaskPath(null)).toBe(false);
});

test("the task survives a sign-out and the sign-in page", () => {
  const target = signOutTarget("/dashboard", "?mode=CHAINAGE&project_id=7&ward=1");
  expect(pendingFieldTask(target.slice(1))).toBe("/dashboard?mode=CHAINAGE&project_id=7&ward=1");
  expect(signOutTarget("/home", "")).toBe("/");
});
